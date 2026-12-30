// Keep the version from the first edit, even if a background refresh completes.
export function draftChanged(base,current) {
  return base!=null && base!==current;
}

export function prepareInquiry(previous,order,item,kind,fields,base) {
  if(item && draftChanged(base,item.version)) return null;
  const data=item?{...fields,kind,version:base??item.version}:fields;
  const key=JSON.stringify([order,item?._id,data]);
  if(previous?.key===key) return previous;
  return {key,body:{...data,requestId:crypto.randomUUID()}};
}
