// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { AvailabilitiesMenu } from "./AvailabilitiesMenu";

afterEach(cleanup);

it("offers saving and management on a one-off week with no saved availability", () => {
  const onApply = vi.fn();
  const onManage = vi.fn();
  const onSaveNew = vi.fn();
  const menu = (savedAvailabilities: { _id: Id<"savedAvailabilities">; name: string }[]) => (
    <AvailabilitiesMenu
      scheduleType="one-off"
      weekOffset={2}
      isSsoUser
      profileId={"profile" as Id<"userProfiles">}
      currentLink={null}
      savedAvailabilities={savedAvailabilities}
      onApply={onApply}
      onManage={onManage}
      onSaveNew={onSaveNew}
      onSaveOverwriteDefault={vi.fn()}
      onUnlink={vi.fn()}
    />
  );
  const { rerender } = render(menu([]));

  fireEvent.click(screen.getByRole("button", { name: "Availabilities" }));
  const applyAction = () => screen.getByRole<HTMLButtonElement>("button", { name: "Apply saved availability..." });
  expect(applyAction().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Save this week as availability..." }));
  expect(onSaveNew).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("button", { name: "Availabilities" }));
  fireEvent.click(screen.getByRole("button", { name: "Manage saved availabilities" }));
  expect(onManage).toHaveBeenCalledOnce();

  rerender(menu([{ _id: "saved" as Id<"savedAvailabilities">, name: "Usual week" }]));
  fireEvent.click(screen.getByRole("button", { name: "Availabilities" }));
  expect(applyAction().disabled).toBe(false);
  fireEvent.click(applyAction());
  expect(onApply).toHaveBeenCalledWith(null);
});
