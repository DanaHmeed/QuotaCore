import { afterAll, describe, expect, it } from "vitest";
import { api, auth, consume, rid, setupAccount, teardown, type TestAccount } from "./helpers.js";

afterAll(teardown);

const reserve = (account: TestAccount, units: number, requestId: string) =>
  api()
    .post("/usage/reserve")
    .set(auth(account))
    .send({ externalUserId: "u1", units, requestId });

const limits = { monthly: 100, max: 100 };

describe("reservations", () => {
  it("holds units so that consume cannot use them", async () => {
    const s = await setupAccount({ account: limits, user: limits });

    expect((await reserve(s.account, 70, rid())).body.accepted).toBe(true);
    expect((await consume(s.account, "u1", 40, rid())).body.accepted).toBe(false);
    expect((await consume(s.account, "u1", 30, rid())).body.accepted).toBe(true);
  });

  it("replays the same requestId without holding twice", async () => {
    const s = await setupAccount({ account: limits, user: limits });
    const id = rid();

    const first = await reserve(s.account, 60, id);
    const retry = await reserve(s.account, 60, id);

    expect(retry.body.replayed).toBe(true);
    expect(retry.body.reservationId).toBe(first.body.reservationId);
    expect((await reserve(s.account, 50, id)).status).toBe(409);

    const usage = await api().get("/usage/users/u1").set(auth(s.account));
    expect(usage.body.user.reservedUnits).toBe(60);
    expect(usage.body.user.remainingUnits).toBe(40);
  });

  it("never holds more than the allowance under concurrency", async () => {
    const s = await setupAccount({ account: limits, user: limits });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => reserve(s.account, 10, rid()))
    );

    expect(results.filter((r) => r.body.accepted).length).toBe(10);
  });
});
