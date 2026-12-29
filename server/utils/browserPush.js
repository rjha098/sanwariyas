import https from "node:https";
import dns from "node:dns";
import {BlockList} from "node:net";

// Browser-generated endpoint URLs only. No userinfo, explicit ports, fragments,
// alternate encodings of the host, or arbitrary provider subdomains.
export function validEndpoint(value) {
  if(typeof value!=="string" || value.length>=1000 || /[\s\\#\x00-\x1f\x7f]/.test(value)) return false;
  let url;
  try { url=new URL(value); } catch {return false;}
  const {hostname:host,pathname:path,search}=url;
  if(value!=="https://"+host+path+search || url.username || url.password || url.port) return false;
  if(["fcm.googleapis.com","android.googleapis.com"].includes(host))
    return !search && /^\/(?:fcm|gcm)\/send\/[A-Za-z0-9_:=.-]+$/.test(path);
  if(host==="updates.push.services.mozilla.com")
    return !search && /^\/wpush\/v[12]\/[A-Za-z0-9_=-]+$/.test(path);
  if(host==="web.push.apple.com")
    return !search && /^\/[A-Za-z0-9_=-]+$/.test(path);
  return /^(?:wns2-)?[a-z]{2,4}[0-9]{1,3}p?\.notify\.windows\.com$/.test(host) &&
    path==="/w/" && /^\?token=[a-zA-Z0-9%+=_/-]+$/.test(search);
}

const reserved=new BlockList();
for(const cidr of ["0.0.0.0/8","10.0.0.0/8","100.64.0.0/10","127.0.0.0/8","169.254.0.0/16",
  "172.16.0.0/12","192.0.0.0/24","192.0.2.0/24","192.88.99.0/24","192.168.0.0/16",
  "198.18.0.0/15","198.51.100.0/24","203.0.113.0/24","224.0.0.0/3"]) {
  const [network,bits]=cidr.split("/");
  reserved.addSubnet(network,Number(bits));
}
export function publicAddress({address,family}) {
  if(family===4) return !reserved.check(address);
  return family===6 && /^[23][\da-f]{3}:/i.test(address) && !/^(2001:(?:0|db8|[12]?[a-f0-9]{1,2}):|2002:|3fff:)/i.test(address);
}
// web-push sends one HTTPS POST and does not follow redirects. Filter DNS
// results in the connecting socket, avoiding a second unchecked lookup.
export const pushAgent=new https.Agent({keepAlive:false,lookup(host,options,done) {
  dns.lookup(host,{...options,all:true},(error,answers)=>{
    if(error) return done(error);
    const safe=answers.filter(publicAddress);
    if(!safe.length) return done(new Error("Push destination unavailable."));
    if(options.all) return done(null,safe);
    done(null,safe[0].address,safe[0].family);
  });
}});
