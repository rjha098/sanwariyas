//File ;- server/middlewares/hide500Detail.js 

export const GENERIC_500 = "Something went wrong. Please try again.";

export const hide500Details = (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 500) {
      console.error("[500] Request failed");
      body = { success: false, message: GENERIC_500,
        ...(typeof body?.error === "string" ? { error: GENERIC_500 } : {}) };
    }
    return json(body);
  };
  next();
};