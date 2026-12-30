// Never proceed with a partial, mixed-up or stale availability response.
export function checkedCart(report, items) {
  if (report?.success!==true || !Array.isArray(report.lines) || !items.length ||
      report.lines.length!==items.length || report.lines.some((line,i)=>
        line?.productId!==items[i].productId || line.lineKey!==(items[i].lineKey||items[i].productId) ||
        !Array.isArray(line.messages) || line.messages.some(m=>typeof m!=="string") ||
        (line.status==="ok")!==(line.messages.length===0) ||
        (line.status!=="unavailable" && !Number.isFinite(line.current?.price)) ||
        !["ok","changed","unavailable"].includes(line.status)))
    throw Error("Unconfirmed cart");
  return report;
}

export function availability(line) {
  if (line?.status==="changed") return "Review changes";
  if (line?.status==="unavailable") return "Unavailable";
  if (line?.status!=="ok") return "Check availability at checkout";
  if (line.current?.canAddMore===true) return "In stock · You can add more";
  if (line.current?.canAddMore===false) return "In stock · No more sets available to add";
  return "In stock";
}
