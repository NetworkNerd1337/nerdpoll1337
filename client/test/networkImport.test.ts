// Network import (#133): the dialog's summary of a plan, what Import would do, and the template it offers.
import { describe, expect, it } from "vitest";
import { CSV_TEMPLATE, planCounts, toApply } from "../src/components/NetworkImport";
import type { ImportPlan } from "../src/lib/types";

const plan = (counts: Partial<ImportPlan["counts"]>): ImportPlan => ({
  rows: [],
  counts: { new: 0, update: 0, unchanged: 0, skipped: 0, error: 0, ...counts },
  ignoredColumns: [],
  message: "",
});

describe("the network import dialog (#133)", () => {
  it("counts a plan's rows, leaving out what is none, and imports only new rows and updates", () => {
    expect(planCounts(plan({ new: 3, update: 1, unchanged: 2, error: 1 }).counts)).toBe("3 new · 1 update · 2 unchanged · 1 error");
    expect(planCounts(plan({ update: 2, skipped: 1, error: 2 }).counts)).toBe("2 updates · 1 skipped · 2 errors");
    expect(planCounts(plan({}).counts)).toBe("");
    expect(toApply(plan({ new: 3, update: 1, unchanged: 2, error: 1 }))).toBe(4);
    expect(toApply(plan({ unchanged: 2 }))).toBe(0);
    expect(toApply(null)).toBe(0);
  });

  it("offers a template with the columns the import reads, documentation addresses, and CRLF line ends", () => {
    const lines = CSV_TEMPLATE.split("\r\n");
    expect(lines[0]).toBe("name,site,description,targets,exclusions,snmp_credentials,ssh_credentials,schedule");
    expect(lines.slice(1, 3).every((line) => /192\.0\.2\.|198\.51\.100\./.test(line))).toBe(true);
    expect(CSV_TEMPLATE.endsWith("\r\n")).toBe(true);
  });
});
