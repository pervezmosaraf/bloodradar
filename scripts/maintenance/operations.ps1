param([ValidateSet('backup','monitor','restore')]$Mode='monitor',
  [string]$Cli='supabase.cmd',[string]$PgDump='C:\Program Files\PostgreSQL\18\bin\pg_dump.exe')
$ErrorActionPreference='Stop'
$dir=Join-Path $HOME 'BloodRadar_Backups\automated'
[IO.Directory]::CreateDirectory($dir)|Out-Null
$ref='bhlwpkdmmkhnkimadxsz'
Add-Type -AssemblyName System.Security
function Invoke-Archive {
  $plan=& $Cli db dump --remote=$ref --dry-run -s auth,public,internal,storage 2>$null
  if($LASTEXITCODE){throw 'connection'}
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=$PgDump
  $start.Arguments='-w --role=postgres -Fc --lock-wait-timeout=5s -n auth -n public -n internal -n storage'
  $start.UseShellExecute=$false
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  $start.CreateNoWindow=$true
  foreach($name in 'PGHOST','PGUSER','PGPORT','PGDATABASE','PGPASSWORD'){
    $line=@($plan|Where-Object{$_ -like "export $name=*"})
    if($line.Count -ne 1){throw 'plan'}
    $start.EnvironmentVariables[$name]=$line[0].Substring(8+$name.Length).Trim('"',"'")
  }
  if($start.EnvironmentVariables['PGHOST'] -notmatch '\.supabase\.(com|co)$'){throw 'host'}
  $start.EnvironmentVariables['PGSSLMODE']='require'
  $start.EnvironmentVariables['PGCONNECT_TIMEOUT']='15'
  $p=[Diagnostics.Process]::Start($start)
  $errors=$p.StandardError.ReadToEndAsync()
  $buf=New-Object IO.MemoryStream
  $p.StandardOutput.BaseStream.CopyTo($buf)
  $p.WaitForExit()
  if($p.ExitCode -or $buf.Length -lt 1000){throw 'dump'}
  $bytes=[Security.Cryptography.ProtectedData]::Protect($buf.ToArray(),$null,'CurrentUser')
  $file=Join-Path $dir ("br-"+[datetime]::UtcNow.ToString('yyyyMMdd-HHmmssfff')+'.dump.dpapi')
  [IO.File]::WriteAllBytes($file,$bytes)
  [IO.File]::WriteAllText("$file.sha256",(Get-FileHash $file).Hash)
}
function Test-Archive {
  $file=(Get-ChildItem $dir -Filter 'br-*.dump.dpapi'|Sort-Object Name -Descending|Select-Object -First 1).FullName
  if(!$file -or (Get-FileHash $file).Hash -ne [IO.File]::ReadAllText("$file.sha256")){throw 'checksum'}
  $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($file),$null,'CurrentUser')
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName='wsl.exe'
  $start.WorkingDirectory=$PSScriptRoot
  $start.Arguments='-d Ubuntu -- bash restore-check.sh'
  $start.UseShellExecute=$false
  $start.RedirectStandardInput=$true
  $p=[Diagnostics.Process]::Start($start)
  $p.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
  $p.StandardInput.Close()
  $p.WaitForExit()
  if($p.ExitCode){throw 'restore'}
}
function Test-Production {
  $query="select exists(select 1 from cron.job j join cron.job_run_details r using(jobid) where j.active and j.jobname='bloodradar_phase7_emergency_cascades' and r.status='succeeded' and r.end_time>now()-interval '3 minutes') and exists(select 1 from public.scheduler_logs where finished_at>now()-interval '3 minutes' and failed_count=0) and not exists(select 1 from public.scheduler_logs where started_at>now()-interval '5 minutes' and failed_count>0) as healthy"
  $result=& $Cli db query --remote=$ref --read-only -o json $query 2>$null |ConvertFrom-Json
  if($LASTEXITCODE){throw 'cli'}
  $health=if($result.psobject.Properties['rows']){$result.rows[0].healthy}else{$result.healthy}
  if($health -isnot [bool] -or !$health){throw 'scheduler'}
  foreach($path in '/','/find-donors','/admin/login'){
    $r=Invoke-WebRequest "https://bloodradar-tau.vercel.app$path" -UseBasicParsing -TimeoutSec 25 -MaximumRedirection 0
    if($r.StatusCode -ne 200 -or $r.Content -notmatch 'BloodRadar'){throw 'site'}
  }
  if(!(Get-ChildItem $dir -Filter 'br-*.dump.dpapi'|Where-Object{$_.LastWriteTime -gt (Get-Date).AddHours(-27) -and (Test-Path "$($_.FullName).sha256")})){throw 'stale backup'}
}
try {
  switch($Mode){backup{Invoke-Archive} restore{Test-Archive} monitor{Test-Production}}
  $status='PASS'
} catch {
  $status='FAIL line '+$_.InvocationInfo.ScriptLineNumber
}
$entry=[datetime]::UtcNow.ToString('o')+" $Mode $status"
Add-Content (Join-Path $dir 'health.log') $entry
Write-Output $entry
if($status -ne 'PASS'){exit 1}
