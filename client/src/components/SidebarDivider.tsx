import type { useSidebarWidth } from "../lib/useSidebarWidth";

/** Between the sidebar and the page (#231): drag it, or use the keyboard. */
export function SidebarDivider({ width, bounds, dragging, divider }: ReturnType<typeof useSidebarWidth>) {
  return (
    <div
      className={`sidebar-divider${dragging ? " is-dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-controls="sidebar"
      aria-valuenow={width}
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuetext={`${width} pixels`}
      title="Drag to resize. Double-click for the default width."
      tabIndex={0}
      {...divider}
    />
  );
}
