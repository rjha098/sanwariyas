// FILE: server/utils/setRules.js
// Pure rules for set-based ordering and colour-wise inventory (no database access).
// A SET is the ordering unit. Its size composition is the same for every colour;
// only the number of available sets differs per colour.

export const MIN_SETS = 2;
export const DEFAULT_LOW_STOCK_SETS = 10;
const MAX_SET_QTY_PER_LINE = 5000;

export const allowedPiecesPerSet = () => {
  const parsed = String(process.env.SET_PIECES_ALLOWED || "4,5")
    .split(",")
    .map((n) => parseInt(n.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0);
  return parsed.length ? parsed : [4, 5];
};

export const normaliseSize = (value) =>
  String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();

export const normaliseColour = (value) => {
  const text = String(value ?? "")
    .trim()
    .replace(/\s+/g, " ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
};

export const colourKey = (value) => normaliseColour(value).toLowerCase();

export const normaliseSetId = (value) =>
  String(value ?? "")
    .trim()
    .replace(/\s+/g, "-")
    .toUpperCase();

export const toWholeNumber = (value) => {
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  const text = String(value ?? "")
    .trim()
    .replace(/,/g, "");
  return /^\d+$/.test(text) ? parseInt(text, 10) : null;
};

// sizes: [{ size, qty }] -> { errors: string[], sizes: normalised[], piecesPerSet }
export const validateComposition = (sizes) => {
  const errors = [];
  const seen = new Set();
  const clean = [];
  if (!Array.isArray(sizes) || sizes.length === 0) {
    return {
      errors: ["Size composition is missing."],
      sizes: [],
      piecesPerSet: 0,
    };
  }
  for (const row of sizes) {
    const size = normaliseSize(row?.size);
    const qty = toWholeNumber(row?.qty);
    if (!size) {
      errors.push("A size name is empty.");
      continue;
    }
    if (qty === null || qty < 1) {
      errors.push(
        `Size ${size}: pieces per set must be a whole number of 1 or more.`,
      );
      continue;
    }
    if (seen.has(size)) {
      errors.push(`Size ${size} is listed more than once for the same set.`);
      continue;
    }
    seen.add(size);
    clean.push({ size, qty });
  }
  const piecesPerSet = clean.reduce((sum, r) => sum + r.qty, 0);
  const allowed = allowedPiecesPerSet();
  if (!errors.length && !allowed.includes(piecesPerSet)) {
    errors.push(
      `A set must contain ${allowed.join(" or ")} pieces in total; this composition adds up to ${piecesPerSet}.`,
    );
  }
  return { errors, sizes: clean, piecesPerSet };
};

export const compositionLabel = (sizes = []) =>
  sizes.map((s) => `${s.size}: ${s.qty}`).join(" | ");

export const stockStatus = (
  availableSets,
  threshold = DEFAULT_LOW_STOCK_SETS,
) => {
  const n = Number(availableSets) || 0;
  if (n <= 0) return "out";
  return n <= threshold ? "low" : "in";
};

export const hasSetConfigs = (product) =>
  Array.isArray(product?.setConfigs) && product.setConfigs.length > 0;

export const findSet = (product, setId) => {
  const id = normaliseSetId(setId);
  return (product?.setConfigs || []).find((s) => s.setId === id) || null;
};

export const findColour = (set, colour) => {
  const key = colourKey(colour);
  return (set?.colours || []).find((c) => colourKey(c.colour) === key) || null;
};

export const totalSetsOf = (set) =>
  (set?.colours || []).reduce(
    (sum, c) => sum + (Number(c.availableSets) || 0),
    0,
  );

export const totalPiecesOfProduct = (product) =>
  (product?.setConfigs || []).reduce(
    (sum, s) => sum + totalSetsOf(s) * (Number(s.piecesPerSet) || 0),
    0,
  );

// Resolves one requested cart line against the SAVED product. Never trusts the client
// for composition or stock. Throws { message } style errors via the supplied factory.
export const resolveSetLine = (product, request, fail, reserved = 0) => {
  const set = findSet(product, request.setId);
  if (!set) throw fail(`${product.name}: the selected set is not available.`);
  const colour = findColour(set, request.colour);
  if (!colour)
    throw fail(`${product.name}: the selected colour is not available.`);
  const sets = toWholeNumber(request.sets);
  if (sets === null || sets < 1)
    throw fail(`${product.name}: enter a whole number of sets.`);
  if (sets > MAX_SET_QTY_PER_LINE)
    throw fail(`${product.name}: quantity is too large.`);
  const composition = validateComposition(set.sizes);
  if (composition.errors.length || composition.piecesPerSet !== set.piecesPerSet ||
      set.sizes.some((s) => !Number.isSafeInteger(s.qty)) ||
      !Number.isSafeInteger(colour.availableSets) || colour.availableSets < 0 ||
      product.setConfigs.filter((s) => s.setId === set.setId).length !== 1 ||
      set.colours.filter((c) => colourKey(c.colour) === colourKey(request.colour)).length !== 1)
    throw fail(`${product.name}: please review this set's composition and stock.`);
  const available = colour.availableSets + reserved;
  if (sets > available) {
    throw fail(
      available === 0
        ? `${product.name} (${colour.colour}) is out of stock.`
        : `${product.name} (${colour.colour}): only ${available} set${available === 1 ? "" : "s"} available.`,
    );
  }
  const piecesPerSet = Number(set.piecesPerSet);
  const sizeTotals = set.sizes.map((s) => ({
    size: s.size,
    qty: s.qty * sets,
  }));
  return {
    setId: set.setId,
    colour: colour.colour,
    sets,
    piecesPerSet,
    pieces: sets * piecesPerSet,
    setSizes: set.sizes.map((s) => ({ size: s.size, qty: s.qty })),
    sizeTotals,
  };
};

export const cartMinSetsError = (totalSets) =>
  totalSets >= MIN_SETS
    ? ""
    : `Minimum order is ${MIN_SETS} sets in total across your cart. You have ${totalSets}.`;
