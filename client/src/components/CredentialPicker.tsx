import { KIND_LABEL } from "../lib/format";
import type { Credential } from "../lib/types";

/** Credentials to tick, in the order ticked: the network form and the network import (#133). */
export function CredentialPicker({ items, selected, onChange }: { items: Credential[]; selected: number[]; onChange: (ids: number[]) => void }) {
  if (items.length === 0) return <p className="muted small">None yet. Add one on the Credentials page.</p>;
  const ordered = [
    ...selected.map((id) => items.find((item) => item.id === id)).filter((item): item is Credential => !!item),
    ...items.filter((item) => !selected.includes(item.id)),
  ];
  return (
    <div className="chips">
      {ordered.map((item) => (
        <label key={item.id} className="chip-option">
          <input
            type="checkbox"
            checked={selected.includes(item.id)}
            onChange={(event) => onChange(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))}
          />
          {selected.includes(item.id) ? `${selected.indexOf(item.id) + 1}. ` : ""}
          {item.name} <span className="muted">({KIND_LABEL[item.kind]})</span>
        </label>
      ))}
    </div>
  );
}
