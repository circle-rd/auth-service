import { describe, expect, it } from "vitest";
import {
  canAdminTargetUser,
  canManageRole,
  DASHBOARD_ROLES,
  hasAnyRole,
  roleRank,
  rolesOf,
} from "./roles.js";

describe("role lists", () => {
  it("splits a comma-separated role string", () => {
    expect(rolesOf("admin, auditor")).toEqual(["admin", "auditor"]);
    expect(rolesOf("")).toEqual([]);
    expect(rolesOf(null)).toEqual([]);
  });

  it("matches on whole roles only", () => {
    expect(hasAnyRole("superadmin", ["admin"])).toBe(false);
    expect(hasAnyRole("user,admin", ["admin"])).toBe(true);
    expect(hasAnyRole(undefined, ["admin"])).toBe(false);
  });

  it("ranks a list by its most privileged role, so a list cannot lower a privilege", () => {
    expect(roleRank("user,admin")).toBe(10);
    expect(roleRank("admin,superadmin")).toBe(0);
    expect(roleRank("developer,user")).toBe(100);
    expect(roleRank("unknown")).toBe(1000);
    expect(roleRank(null)).toBe(1000);
    expect(canManageRole("admin", "user,admin")).toBe(false);
    expect(canManageRole("superadmin", "user,admin")).toBe(true);
  });

  it("orders developers between admins and plain users", () => {
    expect(canManageRole("admin", "developer")).toBe(true);
    expect(canManageRole("developer", "user")).toBe(true);
    expect(canManageRole("developer", "admin")).toBe(false);
    expect(canManageRole("user", "developer")).toBe(false);
  });

  it("lets an admin target every account below the admin role", () => {
    expect(canAdminTargetUser("admin", "user")).toBe(true);
    expect(canAdminTargetUser("admin", "developer")).toBe(true);
    expect(canAdminTargetUser("admin", "admin")).toBe(false);
    expect(canAdminTargetUser("admin", "superadmin")).toBe(false);
    expect(canAdminTargetUser("superadmin", "superadmin")).toBe(true);
  });

  it("keeps both dashboards admin-only for now", () => {
    expect(hasAnyRole("admin", DASHBOARD_ROLES.security)).toBe(true);
    expect(hasAnyRole("admin", DASHBOARD_ROLES.business)).toBe(true);
    expect(hasAnyRole("developer", DASHBOARD_ROLES.security)).toBe(false);
    expect(hasAnyRole("user", DASHBOARD_ROLES.security)).toBe(false);
  });
});
