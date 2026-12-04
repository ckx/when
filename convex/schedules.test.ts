/// <reference types="vite/client" />
// @vitest-environment edge-runtime

import googlyAuthComponent from "@clammet/convex-googly-auth/test";
import { convexTest } from "convex-test";
import { expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function setup() {
  const t = convexTest(schema, modules);
  googlyAuthComponent.register(t);
  const owner = t.withIdentity({ tokenIdentifier: "https://accounts.google.com|owner" });
  const participant = t.withIdentity({ tokenIdentifier: "https://accounts.google.com|participant" });
  const creatorProfileId = await owner.mutation(api.users.ensureProfile, { timezone: "UTC" });
  const profileId = await participant.mutation(api.users.ensureProfile, { timezone: "UTC" });
  const scheduleFields = {
    title: "Game night",
    type: "recurring" as const,
    creatorProfileId,
    creatorTimezone: "UTC",
  };
  return { t, owner, participant, profileId, scheduleFields };
}

const cantDo = { dayKey: "2", timeSlot: "09:00", state: "cant-do" } as const;
const maybe = { dayKey: "2", timeSlot: "09:30", state: "maybe" } as const;

it("defaults new schedules to disallow Can't Do and accepts it on opted-out and legacy schedules", async () => {
  const { t, owner, participant, profileId, scheduleFields } = await setup();
  const scheduleId = await owner.mutation(api.schedules.create, scheduleFields);
  const explicitOptOutId = await owner.mutation(api.schedules.create, {
    ...scheduleFields,
    disallowCantDo: false,
  });
  const legacyId = await t.run((ctx) =>
    ctx.db.insert("schedules", { ...scheduleFields, createdAt: Date.now() })
  );

  const response = { scheduleId, profileId, timezone: "UTC" };
  expect(await participant.mutation(api.selections.set, { ...response, ...cantDo })).toBeNull();
  await participant.mutation(api.selections.batchSet, {
    ...response,
    selections: [cantDo, maybe],
  });
  const schedule = await t.query(api.schedules.get, { scheduleId });
  expect(schedule?.disallowCantDo).toBe(true);
  expect(schedule?.selections.map(({ state }) => state)).toEqual(["maybe"]);

  for (const id of [explicitOptOutId, legacyId]) {
    await participant.mutation(api.selections.set, { ...response, scheduleId: id, ...cantDo });
    const allowingSchedule = await t.query(api.schedules.get, { scheduleId: id });
    expect(allowingSchedule?.selections.map(({ state }) => state)).toEqual(["cant-do"]);
  }
});

it("lets only the creator turn off Can't Do and removes stored responses across cleanup batches", async () => {
  vi.useFakeTimers();
  try {
    const { t, owner, participant, profileId, scheduleFields } = await setup();
    const scheduleId = await owner.mutation(api.schedules.create, {
      ...scheduleFields,
      disallowCantDo: false,
    });
    const response = { scheduleId, profileId, timezone: "UTC" };
    await participant.mutation(api.selections.set, { ...response, ...maybe });
    await t.run(async (ctx) => {
      for (let day = 0; day < 501; day++) {
        const date = new Date(Date.UTC(2026, 0, 1 + day));
        await ctx.db.insert("selections", {
          ...response,
          ...cantDo,
          dayKey: String(date.getUTCDay()),
          isException: true,
          exceptionDate: date.toISOString().slice(0, 10),
          ...(day === 0 ? { source: "calendar", externalEventId: "event" } : {}),
        });
      }
    });

    const disable = { scheduleId, disallowCantDo: true };
    await expect(participant.mutation(api.schedules.setDisallowCantDo, disable))
      .rejects.toThrow("Unauthorized");
    await owner.mutation(api.schedules.setDisallowCantDo, disable);
    const schedule = await t.query(api.schedules.get, { scheduleId });
    expect(schedule?.selections.map(({ state }) => state)).toEqual(["maybe"]);

    await expect(owner.mutation(api.schedules.setDisallowCantDo, {
      scheduleId,
      disallowCantDo: false,
    })).rejects.toThrow("still being removed");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await owner.mutation(api.schedules.setDisallowCantDo, {
      scheduleId,
      disallowCantDo: false,
    });

    await t.mutation(internal.selections.continueBatchSet, {
      ...response,
      selections: [cantDo],
      actorIsCreator: false,
      batchStartedAt: Date.now(),
    });
    const stored = await t.run((ctx) => ctx.db.query("selections").collect());
    expect(stored.map(({ state }) => state)).toEqual(["maybe"]);
    expect(await participant.mutation(api.selections.set, { ...response, ...cantDo })).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it("omits Can't Do from linked availability and keeps the saved template intact", async () => {
  const { t, owner, participant, profileId, scheduleFields } = await setup();
  const scheduleId = await owner.mutation(api.schedules.create, scheduleFields);
  const savedAvailabilityId = await t.run((ctx) =>
    ctx.db.insert("savedAvailabilities", {
      profileId,
      name: "Usual week",
      timezone: "UTC",
      slots: [cantDo, maybe],
    })
  );
  await participant.mutation(api.savedAvailabilities.applyToSchedule, {
    scheduleId,
    savedAvailabilityId,
  });

  const linked = await t.query(api.schedules.get, { scheduleId });
  expect(linked?.selections.map(({ state }) => state)).toEqual(["maybe"]);
  await participant.mutation(api.selections.remove, {
    scheduleId,
    profileId,
    dayKey: cantDo.dayKey,
    timeSlot: cantDo.timeSlot,
    timezone: "UTC",
  });
  await participant.mutation(api.savedAvailabilities.unlinkFromSchedule, { scheduleId });
  const unlinked = await t.query(api.schedules.get, { scheduleId });
  expect(unlinked?.selections.map(({ state }) => state)).toEqual(["maybe"]);
  const template = await t.run((ctx) => ctx.db.get(savedAvailabilityId));
  expect(template?.slots).toEqual([cantDo, maybe]);
});

it("copies saved availability onto one-off dates without linking or overriding calendar nominations", async () => {
  const { t, owner, participant, profileId, scheduleFields } = await setup();
  const scheduleId = await owner.mutation(api.schedules.create, {
    ...scheduleFields,
    type: "one-off",
    dateRangeStart: "2026-11-02",
    dateRangeEnd: "2026-11-09",
  });
  await owner.mutation(api.schedules.setDisallowedSlots, {
    scheduleId,
    slots: [{ dayKey: "2026-11-04", timeSlot: "17:00" }],
  });
  const response = { scheduleId, profileId, timezone: "UTC" };
  await participant.mutation(api.selections.set, {
    ...response,
    dayKey: "2026-11-03",
    timeSlot: "12:00",
    state: "maybe",
  });
  const slots = [
    { dayKey: "0", timeSlot: "20:00", state: "can-do" },
    { dayKey: "1", timeSlot: "08:00", state: "maybe" },
    { dayKey: "3", timeSlot: "09:00", state: "can-do" },
    cantDo,
  ] as const;
  const savedAvailabilityId = await t.run(async (ctx) => {
    await ctx.db.insert("selections", {
      ...response,
      dayKey: "2026-11-02",
      timeSlot: "16:00",
      state: "cant-do",
      source: "calendar",
      externalEventId: "busy",
    });
    const savedAvailabilityId = await ctx.db.insert("savedAvailabilities", {
      profileId,
      name: "Usual week",
      timezone: "America/Los_Angeles",
      slots: [...slots],
    });
    await ctx.db.insert("availabilityLinks", { scheduleId, profileId, savedAvailabilityId });
    return savedAvailabilityId;
  });
  const apply = () => participant.mutation(api.savedAvailabilities.applyToSchedule, {
    scheduleId,
    savedAvailabilityId,
  });
  await apply();
  await apply();

  const schedule = await t.query(api.schedules.get, { scheduleId });
  expect(schedule?.availabilityLinks).toEqual([]);
  expect(schedule?.selections.map(({ dayKey, timeSlot, timezone, state }) => (
    [dayKey, timeSlot, timezone, state]
  ))).toEqual([
    ["2026-11-01", "20:00", "America/Los_Angeles", "can-do"],
    ["2026-11-08", "20:00", "America/Los_Angeles", "can-do"],
    ["2026-11-09", "08:00", "America/Los_Angeles", "maybe"],
  ]);
  const calendarRows = await t.run((ctx) => ctx.db.query("selections")
    .withIndex("by_schedule_profile_source", (q) =>
      q.eq("scheduleId", scheduleId).eq("profileId", profileId).eq("source", "calendar")
    ).collect());
  expect(calendarRows).toEqual([expect.objectContaining({ externalEventId: "busy" })]);

  await participant.mutation(api.selections.set, {
    ...response,
    dayKey: "2026-11-01",
    timeSlot: "20:00",
    timezone: "America/Los_Angeles",
    scheduleDayKey: "2026-11-02",
    state: "maybe",
  });
  const updated = await t.query(api.schedules.get, { scheduleId });
  expect(updated?.selections.find(({ dayKey }) => dayKey === "2026-11-01")?.state).toBe("maybe");
  expect((await t.run((ctx) => ctx.db.get(savedAvailabilityId)))?.slots).toEqual(slots);
});

it("saves only the participant's nominations in the viewed one-off week as weekday slots", async () => {
  const { t, owner, participant, profileId, scheduleFields } = await setup();
  const scheduleId = await owner.mutation(api.schedules.create, {
    ...scheduleFields,
    type: "one-off",
    dateRangeStart: "2026-11-02",
    dateRangeEnd: "2026-11-16",
  });
  const response = { scheduleId, profileId, timezone: "UTC" };
  await participant.mutation(api.selections.batchSet, {
    ...response,
    selections: [
      { dayKey: "2026-11-05", timeSlot: "14:00", state: "maybe" },
      { dayKey: "2026-11-10", timeSlot: "03:00", state: "can-do" },
      { dayKey: "2026-11-16", timeSlot: "03:00", state: "maybe" },
    ],
  });
  await owner.mutation(api.selections.set, {
    ...response,
    profileId: scheduleFields.creatorProfileId,
    dayKey: "2026-11-10",
    timeSlot: "09:00",
    state: "can-do",
  });
  const before = await t.query(api.schedules.get, { scheduleId });
  const saveArgs = { scheduleId, name: "Week of Nov 9", timezone: "America/Los_Angeles" };
  await expect(participant.mutation(api.savedAvailabilities.saveFromOneOffWeek, {
    ...saveArgs,
    weekStartDate: "2026-11-23",
  })).rejects.toThrow("Add nominations to this week");

  await participant.mutation(api.savedAvailabilities.saveFromOneOffWeek, {
    ...saveArgs,
    weekStartDate: "2026-11-09",
  });
  expect(await participant.query(api.savedAvailabilities.listForProfile)).toEqual([
    expect.objectContaining({
      name: saveArgs.name,
      timezone: saveArgs.timezone,
      slots: [
        { dayKey: "1", timeSlot: "19:00", state: "can-do" },
        { dayKey: "0", timeSlot: "19:00", state: "maybe" },
      ],
    }),
  ]);
  expect(await t.query(api.schedules.get, { scheduleId })).toEqual(before);
});
