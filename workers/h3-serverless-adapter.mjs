import {H3Adapter} from './h3-adapter.mjs';
import {H3_LIMITS,realClock} from '../src/h3-lifecycle.js';
// Runs on CPU. Endpoint health, not a warm GPU, controls queue availability.
const APPROVED_GPU_POOLS = new Set(['ADA_32_PRO', 'HOPPER_80', 'BLACKWELL_96', 'AMPERE_80', 'ADA_48_PRO']);
export class H3ServerlessAdapter {
  constructor({endpointId,apiKey,controlApiKey,autoWake=false,maxWorkers=3,fetchImpl=fetch,clock=realClock}) {
    if(!/^[a-zA-Z0-9]{8,40}$/.test(endpointId||'')||!apiKey)throw Error('H3_SERVERLESS_CONFIG');
    if(!Number.isInteger(maxWorkers)||maxWorkers<1||maxWorkers>4)throw Error('H3_SERVERLESS_CONFIG');
    this.endpointId=endpointId;this.key=apiKey;this.controlKey=controlApiKey;this.fetch=fetchImpl;this.directUpload=true;this.clock=clock;this.autoWake=autoWake;this.maxWorkers=maxWorkers;
  }
  async request(path,body) {
    const response=await this.fetch(`https://api.runpod.ai/v2/${this.endpointId}/${path}`,{
      ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
      headers:{authorization:`Bearer ${this.key}`,'content-type':'application/json'},
      redirect:'error',signal:AbortSignal.timeout(25000),
    });
    if(!response.ok){
      const detail=await response.json().catch(()=>null);
      throw Object.assign(Error('H3_SERVERLESS_UNAVAILABLE'),{httpStatus:response.status,
        providerCode:detail?.code,retryable:response.status!==404});
    }
    return response.json();
  }
  async ready(){
    const health=await this.request('health'),w=health.workers||{};
    if(w.unhealthy>0 && !(w.initializing||w.ready||w.running||w.idle))throw Error('H3_SERVERLESS_UNHEALTHY');
  }
  async build(job,{uploadUrl}={}) {
    // Run exactly the same validation as the GPU graph, without downloading media.
    await new H3Adapter('http://127.0.0.1:8188').build({...job,referenceUrl:null});
    if(!uploadUrl)throw Error('UPLOAD_REQUIRED');
    return {job:{id:job.id,prompt:job.prompt,durationSeconds:job.durationSeconds,
      resolution:job.resolution,aspectRatio:job.aspectRatio,referenceUrl:job.referenceUrl||null},uploadUrl};
  }
  async submit(input,_jobId,{assertLease=()=>{}}={}) {
    // Only an explicit paused-endpoint rejection proves no job was accepted.
    // Control-plane activation can precede runtime propagation by a few seconds.
    // Never retry a lost acknowledgement, generic 409, timeout or 5xx response.
    let response;
    for(let attempt=0;attempt<4;attempt++){
      assertLease();
      try{
        response=await this.request('run',{input,policy:{executionTimeout:H3_LIMITS.executionMs,ttl:H3_LIMITS.providerTtlMs}});
        break;
      }catch(error){
        if(error.httpStatus!==409||error.providerCode!=='ENDPOINT_PAUSED'||attempt===3)throw error;
        await this.clock.sleep(5000);
      }
    }
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(response.id||''))throw Error('H3_SERVERLESS_INVALID_ID');
    return `rp:${this.endpointId}:${response.id}`;
  }
  jobId(id) {
    const match=/^rp:([a-zA-Z0-9]{8,40}):([a-zA-Z0-9_-]{1,100})$/.exec(id||'');
    if(!match||match[1]!==this.endpointId)throw Error('H3_PROVIDER_MISMATCH');
    return match[2];
  }
  // Runpod cannot recover an unknown job ID by our metadata. Fail closed.
  async findSubmission(){return null;}
  async cancel(id){await this.request(`cancel/${this.jobId(id)}`,{});}
  async cancelAndVerify(id) {
    const jobId=this.jobId(id);
    try { await this.cancel(id); } catch(error) { if(error.httpStatus!==404)throw error; }
    try {
      const state=await this.request(`status/${jobId}`);
      return ['CANCELLED','FAILED','TIMED_OUT'].includes(state.status);
    } catch(error) { if(error.httpStatus===404)return true;throw error; }
  }
  async control(path='',body,assertLease=()=>{}) {
    if(!this.controlKey)throw Error('H3_SHUTDOWN_CREDENTIAL_REQUIRED');
    await assertLease();
    const response=await this.fetch(`https://api.runpod.io/v2/serverless/${this.endpointId}${path}`,{
      ...(body?{method:'PATCH',body:JSON.stringify(body)}:{}),
      headers:{authorization:`Bearer ${this.controlKey}`,'content-type':'application/json'},
      redirect:'error',signal:AbortSignal.timeout(25000),
    });
    if(!response.ok)throw Error('H3_CONTROL_UNCONFIRMED');
    const result=await response.json();await assertLease();return result;
  }
  async ensureActive(assertLease=()=>{}) {
    if(!this.autoWake)return;
    const check=endpoint=>{
      const pools=endpoint.gpu?.pools||[];
      if(endpoint.id!==this.endpointId||endpoint.gpu?.count!==1
        ||pools.length<1||pools.some(p=>!APPROVED_GPU_POOLS.has(p))
        ||endpoint.workers?.min!==0||!Number.isInteger(endpoint.workers?.max)||endpoint.workers.max<0||endpoint.workers.max>this.maxWorkers)throw Error('H3_ACTIVATION_CONFIG');
    };
    const before=await this.control('',undefined,assertLease);check(before);
    if(before.workers.max<this.maxWorkers){
      // Enable parallel flex workers on demand (min=0 guarantees $0/hr idle).
      // Never replace the endpoint, GPU type, container, model cache or secrets.
      try{await this.control('',{workers:{min:0,max:this.maxWorkers}},assertLease);}catch(error){
        if(error.message==='LEASE_LOST'||error.code==='LEASE_LOST')throw error;
        // A lost PATCH acknowledgement is reconciled with a read, not a second rental.
      }
    }
    const after=await this.control('',undefined,assertLease);check(after);
    if(after.workers.max<1)throw Object.assign(Error('H3_ACTIVATION_UNCONFIRMED'),{retryable:true});
  }
  async shutdownAndVerify(assertLease=()=>{}){
    const before=await this.control('',undefined,assertLease);
    if(before.workers?.min!==0||before.workers?.max!==0){
      try{await this.control('',{workers:{min:0,max:0}},assertLease);}catch(error){
        if(error.message==='LEASE_LOST'||error.code==='LEASE_LOST')throw error;
      }
    }
    const endpoint=await this.control('',undefined,assertLease),workers=await this.control('/workers',undefined,assertLease),health=await this.request('health');
    await assertLease();
    return endpoint.workers?.min===0&&endpoint.workers?.max===0
      &&workers.summary?.total===0&&Array.isArray(workers.workers)&&workers.workers.length===0
      &&health.jobs?.inQueue===0&&health.jobs?.inProgress===0;
  }
  async wait(id,assertLease,{pollMs=4000,submittedAt,executionStartedAt,deadlineAt,onProgress=async()=>{}}={}) {
    const jobId=this.jobId(id),start=submittedAt??this.clock.now();
    const hardDeadline=deadlineAt??start+H3_LIMITS.providerTtlMs;
    let lastSuccess=this.clock.now(),executionStart=executionStartedAt??null;
    while(this.clock.now()<hardDeadline){
      assertLease();let status;
      try{status=await this.request(`status/${jobId}`);lastSuccess=this.clock.now();}
      catch(error){
        if(error.httpStatus===404)throw Object.assign(Error('H3_SERVERLESS_RESULT_UNAVAILABLE'),{retryable:true});
        if(this.clock.now()-lastSuccess>120000)throw Object.assign(error,{retryable:true});
        await this.clock.sleep(pollMs);continue;
      }
      if(status.status==='COMPLETED'){
        const out=status.output;
        if(out?.error||out?.uploaded!==true||!Number.isInteger(out.bytes)||out.bytes<8||out.bytes>52428800
          ||!/^[a-f0-9]{64}$/.test(out.sha256||''))throw Error('H3_SERVERLESS_INVALID_OUTPUT');
        return {...out,executionMs:status.executionTime||0,queueMs:status.delayTime||0};
      }
      if(['FAILED','CANCELLED','TIMED_OUT'].includes(status.status))throw Error('H3_SERVERLESS_JOB_FAILED');
      if(status.status==='IN_PROGRESS'){
        if(executionStart===null){
          executionStart=this.clock.now()-Math.min(Math.max(Number(status.executionTime)||0,0),H3_LIMITS.executionMs);
          await onProgress('generating');
        }
        if(this.clock.now()-executionStart>=H3_LIMITS.executionMs)throw Error('H3_SERVERLESS_EXECUTION_TIMEOUT');
      } else if(status.status==='IN_QUEUE'){
        if(executionStart!==null)throw Error('H3_SERVERLESS_UNEXPECTED_RETRY');
        if(this.clock.now()-start>=H3_LIMITS.preparationMs)throw Error('H3_SERVERLESS_PREPARATION_TIMEOUT');
      } else throw Object.assign(Error('H3_SERVERLESS_UNKNOWN_STATUS'),{retryable:true});
      await this.clock.sleep(pollMs);
    }
    throw Error('H3_SERVERLESS_TIMEOUT');
  }
}
