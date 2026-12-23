import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, pageCount, pageNumbers, pageOf, pageSizeOf } from "../src/lib/paging";

describe("pagination settings (#103)", () => {
  it("offers 10 to 100 a page in steps of 10, starting at 10", () => {
    expect(PAGE_SIZES).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    expect(DEFAULT_PAGE_SIZE).toBe(10);
  });

  it("reads a page size from the address, falling back to 10", () => {
    expect(pageSizeOf("30")).toBe(30);
    expect(pageSizeOf(100)).toBe(100);
    for (const bad of [null, undefined, "", "25", "0", "-10", "110", "abc", "1e9"]) expect(pageSizeOf(bad)).toBe(10);
  });

  it("reads a page number from the address, falling back to 1", () => {
    expect(pageOf("4")).toBe(4);
    for (const bad of [null, "", "0", "-2", "1.5", "x"]) expect(pageOf(bad)).toBe(1);
  });

  it("counts pages, at least one", () => {
    expect(pageCount(0, 10)).toBe(1);
    expect(pageCount(10, 10)).toBe(1);
    expect(pageCount(11, 10)).toBe(2);
    expect(pageCount(87, 20)).toBe(5);
  });
});

describe("page numbers", () => {
  it("lists every page up to seven", () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("keeps the first and last pages and those around the current one, with gaps", () => {
    expect(pageNumbers(1, 20)).toEqual([1, 2, 3, 4, 5, 6, "gap", 20]);
    expect(pageNumbers(4, 20)).toEqual([1, 2, 3, 4, 5, 6, "gap", 20]);
    expect(pageNumbers(10, 20)).toEqual([1, "gap", 8, 9, 10, 11, 12, "gap", 20]);
    expect(pageNumbers(17, 20)).toEqual([1, "gap", 15, 16, 17, 18, 19, 20]);
    expect(pageNumbers(20, 20)).toEqual([1, "gap", 15, 16, 17, 18, 19, 20]);
  });

  it("always shows the current page, never more than nine entries, and no gap that hides one page alone", () => {
    for (let pages = 1; pages <= 40; pages++) {
      for (let page = 1; page <= pages; page++) {
        const list = pageNumbers(page, pages);
        expect(list).toContain(page);
        expect(list.length).toBeLessThanOrEqual(9);
        expect(list[0]).toBe(1);
        expect(list.at(-1)).toBe(pages);
        const numbers = list.filter((item): item is number => item !== "gap");
        // In order, no repeats, and every gap stands for two pages or more.
        for (let index = 1; index < list.length; index++) {
          const before = list[index - 1];
          const item = list[index];
          if (item === "gap" || before === "gap") continue;
          expect(item).toBe(before! + 1);
        }
        list.forEach((item, index) => {
          if (item !== "gap") return;
          expect((list[index + 1] as number) - (list[index - 1] as number)).toBeGreaterThan(2);
        });
        expect(new Set(numbers).size).toBe(numbers.length);
      }
    }
  });
});
