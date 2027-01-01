import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Projects,digest,writeJson } from "../host/projects.js";
import { Runs } from "../host/runs.js";

export const column={kind:"initial",object_id:"n_in",component:"COD",unit:"mg/L",id:"x"};
export function table(count=3) {
  return {name:"试算",columns:[column],label_keys:["group"],rows:Array.from({length:count},(_,i)=>({
    case_id:"r"+i,name:"方案 "+i,labels:["g"+i%2],values:[i+2],
  }))};
}

export function fixture(t,options={}) {
  const tmp=fs.mkdtempDisposableSync(path.join(fs.realpathSync(os.tmpdir()),"aw-batch-"));
  const projects=new Projects(tmp.path);
  writeJson(projects.registry,[]);
  const entry=projects.createWorkspace(randomUUID(),digest(randomUUID()),undefined,options.template);
  const jobs=[];
  const ctx={jobs:{start(job) {
    if (options.registerError) throw Error();
    const id=randomUUID();
    const handle=job.run({id,append(){}});
    jobs.push({...job,...handle,id});
    return id;
  },kill(id){jobs.find(j=>j.id===id)?.cancel();}}};
  const runs=new Runs(ctx,projects);
  writeJson(path.join(tmp.path,".aw-writer.lock"),{nonce:randomUUID()});
  ctx.subprocess=pythonHost().ctx.subprocess;
  const project_id=entry.projectId;
  const base={project_id,expected_generation:projects.catalog(entry).generation,expected_revision:1};
  const call=(args,context)=>runs.batches.call(entry,{project_id,...args},context);
  const cmd=(action,args={})=>({action,request_id:randomUUID(),...args});
  const req=(action="run",plan=table())=>cmd(action,{...base,plan});
  const status=(id,fields={})=>call({action:"status",sim_batch_id:id,...fields});
  const file=projects.file(entry,project_id);
  t.after(async()=>{await runs.close();tmp.remove();});
  return {entry,projects,runs,ctx,call,req,base,cmd,status,jobs,file,root:tmp.path};
}

function pythonHost() {
  const processes = [];
  const ctx={subprocess:{spawn({argv,cwd,env,signal,stdio}) {
    const child=spawn(argv[0],argv.slice(1),{cwd,env:{...process.env,...env},stdio:"pipe"});
    processes.push(child);
    const stop=()=>child.kill("SIGKILL");
    signal.addEventListener("abort",stop,{once:true});
    const done=new Promise((resolve,reject)=>{
      child.once("error",reject);
      child.once("close",exitCode=>{signal.removeEventListener("abort",stop);resolve({exitCode});});
    });
    function collect(stream,config) {
      if(config==="pipe") return;
      const chunks=[];
      stream.on("data",c=>chunks.push(c));
      return {readFrom:()=>({text:Buffer.concat(chunks).toString(),lossy:false})};
    }
    return {done,stdin:child.stdin,stdout:child.stdout,terminate:stop,waitForExit:()=>done,
      collected:{stdout:collect(child.stdout,stdio.stdout),stderr:collect(child.stderr,stdio.stderr)}};
  }}};
  return {ctx,processes};
}
