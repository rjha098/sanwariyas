import { describe, it, expect } from "vitest";
import { validateAddressInput } from "../utils/addressRules.js";
import {
  addToBook,
  updateInBook,
  removeFromBook,
  setDefaultInBook,
} from "../utils/addressBook.js";

const good = {
  label: "Home",
  addressLine1: "12 MG Road",
  addressLine2: "",
  city: "Jaipur",
  state: "Rajasthan",
  pincode: "302029",
  country: "India",
  alternatePhone: "",
};
const mk = (n, extra = {}) => ({
  ...good,
  addressLine1: `House ${n}`,
  _id: `id${n}`,
  isDefault: false,
  ...extra,
});

describe("address validation", () => {
  it("accepts a valid Indian address", () => {
    const r = validateAddressInput(good);
    expect(r.value.pincode).toBe("302029");
  });
  it("rejects bad Indian PIN", () => {
    expect(validateAddressInput({ ...good, pincode: "3020" }).field).toBe(
      "pincode",
    );
    expect(validateAddressInput({ ...good, pincode: "30202A" }).field).toBe(
      "pincode",
    );
  });
  it("accepts international postal codes and rejects junk", () => {
    expect(
      validateAddressInput({
        ...good,
        country: "United Kingdom",
        state: "England",
        pincode: "SW1A 1AA",
      }).value.country,
    ).toBe("United Kingdom");
    expect(
      validateAddressInput({
        ...good,
        country: "United States",
        state: "New York",
        pincode: "!!",
      }).field,
    ).toBe("pincode");
  });
  it("rejects missing required fields and bad label/phone", () => {
    expect(validateAddressInput({ ...good, addressLine1: "" }).field).toBe(
      "addressLine1",
    );
    expect(validateAddressInput({ ...good, city: "" }).field).toBe("city");
    expect(validateAddressInput({ ...good, state: "" }).field).toBe("state");
    expect(validateAddressInput({ ...good, label: "Shop" }).field).toBe(
      "label",
    );
    expect(
      validateAddressInput({ ...good, alternatePhone: "12ab" }).field,
    ).toBe("alternatePhone");
    expect(
      validateAddressInput({ ...good, alternatePhone: "+91 98765 43210" }).value
        .alternatePhone,
    ).toBe("+91 98765 43210");
  });
  it("rejects non-string objects (injection attempt) and over-long text", () => {
    expect(validateAddressInput({ ...good, city: { $gt: "" } }).error).toBe(
      "Invalid address.",
    );
    expect(
      validateAddressInput({ ...good, addressLine1: "x".repeat(201) }).field,
    ).toBe("addressLine1");
    expect(validateAddressInput(null).error).toBe("Invalid address.");
  });
  it("defaults label to Home and country to India", () => {
    const r = validateAddressInput({ ...good, label: undefined, country: "" });
    expect(r.value.label).toBe("Home");
    expect(r.value.country).toBe("India");
  });
});

describe("address book rules", () => {
  it("first saved address becomes default, second does not", () => {
    const a = addToBook([], good);
    expect(a.list[0].isDefault).toBe(true);
    const b = addToBook([{ ...a.list[0], _id: "id1" }], {
      ...good,
      addressLine1: "Other Road",
    });
    expect(b.list[1].isDefault).toBe(false);
  });
  it("blocks duplicates (case / spacing insensitive)", () => {
    const list = [mk(1)];
    const r = addToBook(list, { ...good, addressLine1: "  house   1 " });
    expect(r.status).toBe(409);
    expect(r.existingId).toBe("id1");
  });
  it("enforces the 10-address limit", () => {
    const list = Array.from({ length: 10 }, (_, i) => mk(i + 1));
    expect(addToBook(list, { ...good, addressLine1: "Eleventh" }).status).toBe(
      400,
    );
  });
  it("update keeps id and default flag, blocks duplicate of another address", () => {
    const list = [mk(1, { isDefault: true }), mk(2)];
    const ok = updateInBook(list, "id2", {
      ...good,
      addressLine1: "New street",
    });
    expect(ok.list[1]._id).toBe("id2");
    expect(ok.list[1].isDefault).toBe(false);
    expect(ok.list[1].addressLine1).toBe("New street");
    expect(
      updateInBook(list, "id2", { ...good, addressLine1: "House 1" }).status,
    ).toBe(409);
  });
  it("update / delete / default of an id that is not in THIS user's list -> 404", () => {
    const list = [mk(1)];
    expect(updateInBook(list, "someone-elses", good).status).toBe(404);
    expect(removeFromBook(list, "someone-elses").status).toBe(404);
    expect(setDefaultInBook(list, "someone-elses").status).toBe(404);
  });
  it("deleting the default promotes the first remaining address", () => {
    const list = [mk(1, { isDefault: true }), mk(2), mk(3)];
    const r = removeFromBook(list, "id1");
    expect(r.list.length).toBe(2);
    expect(r.list[0].isDefault).toBe(true);
    expect(r.list[1].isDefault).toBe(false);
  });
  it("deleting a non-default keeps the default", () => {
    const list = [mk(1, { isDefault: true }), mk(2)];
    expect(removeFromBook(list, "id2").list[0].isDefault).toBe(true);
  });
  it("deleting the only address leaves an empty list", () => {
    expect(
      removeFromBook([mk(1, { isDefault: true })], "id1").list.length,
    ).toBe(0);
  });
  it("set default switches exactly one default", () => {
    const list = [mk(1, { isDefault: true }), mk(2), mk(3)];
    const r = setDefaultInBook(list, "id3");
    expect(r.list.map((a) => a.isDefault).join()).toBe("false,false,true");
  });
});
