import { DeviceTable } from "../components/DeviceTable";
import { PageHead } from "../components/ui";

export function DevicesPage() {
  return (
    <>
      <PageHead title="Devices" lead="Every device NerdPoll has discovered. Select one for interfaces and neighbors." />
      <section className="card">
        <DeviceTable pageKey="" showExport />
      </section>
    </>
  );
}
