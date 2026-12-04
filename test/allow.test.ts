import { describe, expect, test } from "bun:test";
import { allowFor } from "../api-tools";
import { world } from "./world";

const API = "https://api.hubapi.com";

/** The card's `allow`: not in the pinned ConfirmSpec type, so read past it. */
const allowOf = (card: object | undefined): unknown =>
  (card as { allow?: unknown } | undefined)?.allow;

describe("allowFor", () => {
  test("a merge gets its own scope and a plain label", () => {
    expect(allowFor("POST", `${API}/crm/v3/objects/companies/merge`)).toEqual({
      scope: "POST /crm/v3/objects/companies/merge",
      label: "merging companies",
    });
  });

  test("a PATCH of one record: the id becomes {id}, and two ids give the same scope", () => {
    const one = allowFor("PATCH", `${API}/crm/v3/objects/companies/123`);
    expect(one).toEqual({
      scope: "PATCH /crm/v3/objects/companies/{id}",
      label: "updating companies",
    });
    expect(allowFor("patch", `${API}/crm/v3/objects/companies/987654321`)).toEqual(one);
    // Another object type is another scope.
    expect(allowFor("PATCH", `${API}/crm/v3/objects/contacts/123`)?.scope).toBe(
      "PATCH /crm/v3/objects/contacts/{id}",
    );
    // A contact named by its email is a record id too.
    expect(
      allowFor("PATCH", `${API}/crm/v3/objects/contacts/ada%40example.com?idProperty=email`)?.scope,
    ).toBe("PATCH /crm/v3/objects/contacts/{id}");
  });

  test("the query string is not part of the scope", () => {
    expect(allowFor("PATCH", `${API}/crm/v3/objects/deals/5?idProperty=hs_object_id`)).toEqual(
      allowFor("PATCH", `${API}/crm/v3/objects/deals/6`),
    );
  });

  test("known kinds get plain labels; others name the method and path", () => {
    expect(allowFor("POST", `${API}/crm/v3/objects/contacts`)?.label).toBe("creating contacts");
    expect(allowFor("POST", `${API}/crm/v3/objects/deals/batch/update`)?.label).toBe(
      "updating deals in batches",
    );
    expect(
      allowFor("PUT", `${API}/crm/v4/objects/companies/1/associations/default/contacts/2`),
    ).toEqual({
      scope: "PUT /crm/v4/objects/companies/{id}/associations/default/contacts/{id}",
      label: "creating associations from companies to contacts",
    });
    expect(allowFor("POST", `${API}/crm/v4/associations/deals/companies/batch/create`)).toEqual({
      scope: "POST /crm/v4/associations/deals/companies/batch/create",
      label: "creating associations from deals to companies",
    });
    expect(allowFor("POST", `${API}/crm/v3/properties/companies`)).toEqual({
      scope: "POST /crm/v3/properties/companies",
      label: "POST /crm/v3/properties/companies calls",
    });
  });

  test("the scope is no broader than its label", () => {
    const merge = allowFor("POST", `${API}/crm/v3/objects/companies/merge`);
    const create = allowFor("POST", `${API}/crm/v3/objects/companies`);
    const contactsMerge = allowFor("POST", `${API}/crm/v3/objects/contacts/merge`);
    expect(new Set([merge?.scope, create?.scope, contactsMerge?.scope]).size).toBe(3);
    // A PUT on a record is not "updating companies".
    expect(allowFor("PUT", `${API}/crm/v3/objects/companies/1`)?.label).toBe(
      "PUT /crm/v3/objects/companies/{id} calls",
    );
  });

  test("never offered for deletes, archives, GDPR, users, settings, tokens or a bad URL", () => {
    const never: [string, string][] = [
      ["DELETE", `${API}/crm/v3/objects/companies/123`],
      ["delete", `${API}/crm/v4/objects/companies/1/associations/contacts/2`],
      ["POST", `${API}/crm/v3/objects/companies/batch/archive`],
      ["POST", `${API}/crm/v4/associations/companies/contacts/batch/archive`],
      ["POST", `${API}/crm/v3/objects/contacts/gdpr-delete`],
      ["POST", `${API}/crm/v3/objects/contacts/purge`],
      ["PUT", `${API}/crm/v3/lists/7/memberships/remove`],
      ["PUT", `${API}/crm/v3/lists/7/memberships/add-and-remove`],
      ["POST", `${API}/communication-preferences/v3/unsubscribe`],
      ["POST", `${API}/settings/v3/users`],
      ["PUT", `${API}/settings/v3/users/5`],
      ["PATCH", `${API}/crm/v3/owners/5`],
      ["POST", `${API}/webhooks/v3/123/subscriptions`],
      ["POST", `${API}/oauth/v1/token`],
      ["POST", `${API}/oauth/v1/access-tokens/abc`],
      ["PUT", `${API}/settings/v3/permissions`],
      ["POST", `${API}/secrets/v1`],
      ["POST", "not a url"],
      ["POST", `${API}/crm/v3/objects/%zz`],
    ];
    for (const [method, url] of never) {
      expect([method, url, allowFor(method, url)]).toEqual([method, url, undefined]);
    }
  });
});

describe("cards offer Always allow only where prifly lists confirm-allow", () => {
  const routes = {
    "POST /crm/v3/objects/companies/merge": { id: "9" },
    "POST /crm/v3/objects/companies": { id: "77" },
    "GET /crm/v3/objects/companies/5": { id: "5", properties: { name: "Acme", phone: "1" } },
    "PATCH /crm/v3/objects/companies/5": { id: "5" },
    "POST /crm/v3/objects/notes": { id: "3" },
    "DELETE /crm/v3/objects/companies/5": new Response(null, { status: 204 }),
  };
  const merge = {
    method: "POST",
    path: "/crm/v3/objects/companies/merge",
    body: { primaryObjectId: "1", objectIdToMerge: "2" },
  };

  test("hubspot_api: a merge carries allow with the feature, and none without it", async () => {
    const on = await world({ settings: { writes: true }, routes, features: ["confirm-allow"] });
    await on.call("hubspot_api", merge);
    expect(allowOf(on.fake.confirms[0])).toEqual({
      scope: "POST /crm/v3/objects/companies/merge",
      label: "merging companies",
    });
    const off = await world({ settings: { writes: true }, routes });
    await off.call("hubspot_api", merge);
    expect(off.fake.confirms).toHaveLength(1);
    expect("allow" in (off.fake.confirms[0] ?? {})).toBe(false);
  });

  test("hubspot_api: a DELETE never carries allow, even with the feature", async () => {
    const { call, fake } = await world({
      settings: { writes: true },
      routes,
      features: ["confirm-allow"],
    });
    await call("hubspot_api", { method: "DELETE", path: "/crm/v3/objects/companies/5" });
    expect(fake.confirms).toHaveLength(1);
    expect("allow" in (fake.confirms[0] ?? {})).toBe(false);
  });

  test("the curated writes carry allow per tool and object type", async () => {
    const { call, fake } = await world({
      settings: { writes: true },
      routes,
      features: ["confirm-allow"],
    });
    await call("hubspot_create", { object: "companies", properties: { name: "Acme" } });
    await call("hubspot_update", { object: "companies", id: "5", properties: { phone: "2" } });
    await call("hubspot_log_note", { object: "companies", id: "5", body: "hi" });
    expect(fake.confirms.map(allowOf)).toEqual([
      { scope: "create companies", label: "creating companies" },
      { scope: "update companies", label: "updating companies" },
      { scope: "note companies", label: "logging notes on companies" },
    ]);
  });

  test("the curated writes carry no allow without the feature", async () => {
    const { call, fake } = await world({ settings: { writes: true }, routes });
    await call("hubspot_create", { object: "companies", properties: { name: "Acme" } });
    await call("hubspot_update", { object: "companies", id: "5", properties: { phone: "2" } });
    await call("hubspot_log_note", { object: "companies", id: "5", body: "hi" });
    expect(fake.confirms).toHaveLength(3);
    for (const card of fake.confirms) expect("allow" in card).toBe(false);
  });
});
