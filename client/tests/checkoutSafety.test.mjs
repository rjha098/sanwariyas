import test from "node:test";
import {registerHooks} from 'node:module'
import assert from 'node:assert/strict'
const hook=registerHooks({resolve(spec,ctx,next){
 if(spec==='./tokenStorage') return next('./tokenStorage.js',ctx);
 if(spec==='@/lib/cashfree'||spec==='@/lib/api')return next(spec.slice(2)==='lib/api'?'./api.js':'./cashfree.js',ctx)
 return next(spec,ctx)
}})
const { default:api, createPaymentSession }=await import('../src/lib/api.js')
const cf=await import('../src/lib/cashfree.js')
const {runPaymentFlow}=await import('../src/lib/payFlow.js')
hook.deregister()

test("SDK retries a failed script and verifies redirect errors, including rejected promises",async()=>{
  const id="abc123456789abcdefabcdef";
  globalThis.window={};
  let removed=0;
  globalThis.document={createElement:()=>({remove(){removed++}}),body:{appendChild(el){el.onerror()}}};
  await assert.rejects(cf.getCashfree);
  await assert.rejects(cf.getCashfree);
  assert.equal(removed,2);
  globalThis.fetch=async()=>({ok:true,json:async()=>({mode:"sandbox"})});
  const requests=[];
  api.defaults.adapter=async config=>{
    requests.push(config);
    return {status:200,headers:{},config,data:{success:true,order:{_id:id,paymentStatus:"paid"},paymentStatus:"paid"}};
  };
  await createPaymentSession("test",id,{amount:100,revision:2});
  assert.deepEqual(JSON.parse(requests[0].data),{amount:100,revision:2,applePaySupported:false});
  for(const fail of [false,true]){
    window.Cashfree=()=>({checkout:async()=>{if(fail)throw Error();return {error:{}}}});
    const states=[];
    assert.equal(await runPaymentFlow({token:"test",orderId:id,requiresRedirect:true,paymentSessionId:"test",
      onUpdate:r=>states.push(r.status)}),"paid");
    assert.deepEqual(states,["redirecting","verifying","paid"]);
  }
  assert.equal(requests.length,3);
});
