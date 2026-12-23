import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const base = "http://127.0.0.1:39874";
const routes = ["/login", "/admin/login", "/register", "/register-donor", "/find-donors", "/about", "/contact"];
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p","39874"], {stdio:"inherit"});
const end = once(server,"exit");
async function hit(route) {
  const start = performance.now();
  const res = await fetch(base+route,{redirect:"error",signal:AbortSignal.timeout(15000)});
  assert.equal(res.status,200);
  assert.equal(res.headers.get("x-frame-options"),"DENY");
  assert.equal(res.headers.get("x-content-type-options"),"nosniff");
  assert.match(await res.text(),/BloodRadar/);
  return performance.now()-start;
}
try {
  for(let i=0;i<60;i++){
    assert.equal(server.exitCode,null);
    try { await hit("/login"); break; } catch { await delay(250); }
  }
  assert.equal(server.exitCode,null);
  for(const route of routes) await hit(route);
  const timings=[];
  await Promise.all(Array.from({length:25},async (_,worker)=>{
    for(let i=0;i<10;i++) timings.push(await hit(routes[(worker+i)%routes.length]));
  }));
  timings.sort((a,b)=>a-b);
  console.log("PASS",timings.length,"responses, 25 workers, p95 ms",Math.ceil(timings[237]));
} finally {
  server.kill();
  await end;
}
