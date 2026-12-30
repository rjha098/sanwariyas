import test from "node:test";
import assert from "node:assert/strict";
import {draftChanged,prepareInquiry} from "../src/lib/inquiryDraft.mjs";

const ticket={_id:"inquiry",version:0}, edited={...ticket,version:1};
test("lost admin response reuses the request key and blocks a retry after refresh",()=>{
  const reply=(previous,item)=>prepareInquiry(previous,"order",item,"reply",{text:"Received"},0);
  const saved=reply(null,ticket);
  assert.equal(reply(saved,ticket).body.requestId,saved.body.requestId);
  assert.equal(reply(saved,edited),null);
  assert.equal(saved.body.version,0);
});
test("a draft cannot reopen a ticket until the new version has been reviewed",()=>{
  assert.equal(draftChanged(0,1),true);
  const update=base=>prepareInquiry(null,"order",edited,"status",{status:"in_progress"},base);
  assert.equal(update(0),null);
  assert.equal(update(1).body.version,1);
});
test("customer retry is stable for the same form but distinct across orders",()=>{
  const submit=(prior,order)=>prepareInquiry(prior,order,null,"reply",{message:"Update please"},null);
  const first=submit(null,"first");
  assert.equal(submit(first,"first").body.requestId,first.body.requestId);
  assert.notEqual(submit(first,"second").body.requestId,first.body.requestId);
});
