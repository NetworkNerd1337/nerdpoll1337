import { useEffect, useRef, useState } from "react";
import { get, query } from "../lib/api";
import { choicesOf, leftOutText, SHARED_FILTERS, sharedChange, type SharedFilter, type SharedValues } from "../lib/filters";
import type { DeviceFilters, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Changes = Record<string, string | undefined>;

/**
 * The filters pages share (#262), in one order with one set of labels. Each lists only values in use. OS version shows
 * once a platform is chosen, as its versions belong to that platform.
 */
export function SharedFilters({ fields, values, networks, onChange }: { fields: readonly SharedFilter[]; values: SharedValues; networks: readonly Pick<Network, "id" | "name">[] | undefined; onChange: (changes: Changes) => void }) {
  const networkId = values.networkId ?? "";
  const platform = values.platform ?? "";
  const { data } = useLoad(() => get<{ filters: DeviceFilters }>(`/devices/filters${query({ networkId, platform })}`), [networkId, platform]);
  return (
    <>
      {SHARED_FILTERS.filter(({ id }) => fields.includes(id) && (id !== "osVersion" || platform || values.osVersion)).map(({ id, label, any }) => {
        const chosen = values[id] ?? "";
        const choices = id === "networkId" ? (networks ?? []).map((network) => ({ value: String(network.id), label: network.name })) : choicesOf(id, data?.filters, chosen);
        return (
          <select key={id} className="input shared-filter" aria-label={label} value={chosen} disabled={id !== "networkId" && !chosen && choices.length === 0} onChange={(event) => onChange(sharedChange(id, event.target.value))}>
            <option value="">{any}</option>
            {choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        );
      })}
    </>
  );
}

/** Shown once any filter is chosen: takes them all away. */
export function ClearFilters({ when, label = "Clear filters", onClear }: { when: boolean; label?: string; onClear: () => void }) {
  if (!when) return null;
  return (
    <button type="button" className="btn btn-small btn-ghost" onClick={onClear}>
      {label}
    </button>
  );
}

/** With a site chosen, the crypto endpoints that are at no site. */
export function SiteLeftOut({ count }: { count: number | null | undefined }) {
  const text = leftOutText(count, "endpoint is", "endpoints are", "no one device holds its address, so it is at no site.");
  return text ? <p className="small muted">{text}</p> : null;
}

/** A search box that follows the address and writes to it a moment after the last key. */
export function SearchInput({ value, label, placeholder, onSearch }: { value: string; label: string; placeholder: string; onSearch: (text: string) => void }) {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  // The address changed under the box: Clear filters, Back, or a link.
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(value);
  }, [value]);
  useEffect(() => {
    const words = text.trim();
    if (words === sent.current) return;
    const timer = window.setTimeout(() => {
      sent.current = words;
      onSearch(words);
    }, 250);
    return () => window.clearTimeout(timer);
    // onSearch is new on every render.
  }, [text]);
  return <input className="input grow" type="search" aria-label={label} placeholder={placeholder} value={text} onChange={(event) => setText(event.target.value)} />;
}

type Match = { id: number; name: string; managementIp: string };
const written = (match: Match) => (match.managementIp && match.managementIp !== match.name ? `${match.name} (${match.managementIp})` : match.name);

/** One device, found by typing part of its name or address, and then a pill that takes the filter away. */
export function DeviceFilter({ deviceId, onChange }: { deviceId: string; onChange: (deviceId: string | undefined) => void }) {
  const [text, setText] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  const device = useLoad(() => (deviceId ? get<{ device: { name: string } }>(`/devices/${deviceId}`) : Promise.resolve(undefined)), [deviceId]);
  useEffect(() => {
    const words = text.trim();
    if (!words) return;
    const timer = window.setTimeout(() => {
      get<{ items: Match[] }>(`/devices${query({ search: words, pageSize: 20 })}`)
        .then((found) => setMatches(found.items))
        .catch(() => undefined);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [text]);
  const choose = (words: string, only = false) => {
    const wanted = words.trim().toLowerCase();
    const named = matches.filter((match) => [written(match), match.name, match.managementIp].some((name) => name.toLowerCase() === wanted));
    const found = named.length === 1 ? named[0] : only && matches.length === 1 ? matches[0] : undefined;
    if (!found) return;
    setText("");
    onChange(String(found.id));
  };
  if (deviceId) {
    return (
      <span className="pill">
        Device: {device.data?.device.name ?? `#${deviceId}`}
        <button type="button" className="link-button" aria-label="Show every device" onClick={() => onChange(undefined)}>
          ✕
        </button>
      </span>
    );
  }
  return (
    <>
      <input
        className="input shared-filter"
        aria-label="Device"
        placeholder="Any device"
        autoComplete="off"
        list="filter-devices"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          // A choice from the list is written whole. Typing never is, until Enter.
          if (matches.some((match) => written(match) === event.target.value)) choose(event.target.value);
        }}
        onKeyDown={(event) => event.key === "Enter" && choose(text, true)}
      />
      <datalist id="filter-devices">
        {matches.map((match) => (
          <option key={match.id} value={written(match)} />
        ))}
      </datalist>
    </>
  );
}
