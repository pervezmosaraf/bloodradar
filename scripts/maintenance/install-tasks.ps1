param([Parameter(Mandatory)][string]$Cli)
$ErrorActionPreference='Stop'
$hostPath=(Get-Process -Id $PID).Path
$target=Join-Path $HOME 'BloodRadar_Backups\runner'
[IO.Directory]::CreateDirectory($target)|Out-Null
$files='operations.ps1','restore-check.sh'
foreach($file in $files){
  $source=Join-Path $PSScriptRoot $file
  $copy=Join-Path $target $file
  if(Test-Path $copy){
    if((Get-FileHash $copy).Hash -ne (Get-FileHash $source).Hash){throw 'Review existing runner before replacement.'}
  }else{Copy-Item -LiteralPath $source -Destination $copy}
}
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
foreach($mode in 'monitor','backup'){
  $name="BloodRadar-$mode"
  $argsText='-NoProfile -NonInteractive -WindowStyle Hidden -File "'+(Join-Path $target 'operations.ps1')+'" -Mode '+$mode+' -Cli "'+(Resolve-Path $Cli).Path+'"'
  $action=New-ScheduledTaskAction -WorkingDirectory $target -Execute $hostPath -Argument $argsText
  $trigger=if($mode -eq 'backup'){New-ScheduledTaskTrigger -Daily -At '21:30'}else{New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(10) -RepetitionInterval (New-TimeSpan -Minutes 10)}
  Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal (New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited) |Select-Object TaskName,State
  Start-ScheduledTask -TaskName $name
}
