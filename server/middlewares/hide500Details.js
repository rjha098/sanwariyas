//File ;- server/middlewares/hide500Detail.js 

import {randomUUID,createHash} from "node:crypto";
const requestId=Symbol("requestId");
const logged=Symbol("logged");

export function logFailure(req,operation,error) {
  if(req[logged]) return;
  req[logged]=true;
  const id=String(req.params?.orderId||"");
  const stack=typeof error?.stack==="string" ? error.stack.split("\n").slice(1)
    .map(line=>line.match(/\/(controllers|middlewares|services|utils|models)\/([a-zA-Z0-9_-]+\.js:\d+:\d+)\)?$/))
    .filter(Boolean).slice(0,3).map(m=>m[1]+"/"+m[2]) : [];
  console.error(JSON.stringify({
    method:/^(GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD)$/.test(req.method)?req.method:"OTHER",
    route:typeof req.route?.path==="string"?req.route.path:"unmatched",
    requestId:req[requestId] || randomUUID(),operation,
    order:/^[0-9a-f]{24}$/i.test(id)?createHash("sha256").update(id).digest("hex").slice(0,12):undefined,
    error:["Error","TypeError","ValidationError","CastError","MongoServerError","AxiosError","RangeError"].includes(error?.name)
      ? error.name : "Error",stack,
  }));
}

export const GENERIC_500 = "Something went wrong. Please try again.";

export const hide500Details = (req, res, next) => {
  req[requestId]=randomUUID();
  res.setHeader("X-Request-ID",req[requestId]);
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 500) {
      logFailure(req,"response");
      body = { success: false, message: GENERIC_500,
        ...(typeof body?.error === "string" ? { error: GENERIC_500 } : {}) };
    }
    return json(body);
  };
  next();
};