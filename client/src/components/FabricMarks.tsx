import type { ReactNode } from "react";
import { EMBLEM, type FabricKind } from "../lib/fabric";

// The front of each device in the 2-D view of the cluster (#315) and in the legend, in hundredths of a unit: a master 110
// wide and 150 high, a slave 130 by 62, and a polling agent's switch 170 by 40. The colors come from the device's own, in
// client/src/index.css. The 3-D view has models of the same devices, in lib/fabricDevices.ts.

const times = (count: number, draw: (at: number) => ReactNode): ReactNode[] => Array.from({ length: count }, (_, at) => draw(at));

const Emblem = ({ kind }: { kind: FabricKind }) => <path className="fabric-etch" d={EMBLEM[kind]} />;

function TowerFront({ kind }: { kind: "master" | "standby" }) {
  return (
    <>
      <rect className="fabric-plate" x={8} y={8} width={94} height={134} rx={6} />
      <rect className="fabric-screen" x={15} y={15} width={80} height={27} rx={4} />
      <g transform="translate(31 28.5) scale(0.5)">
        <g className="fabric-on-screen"><Emblem kind={kind} /></g>
      </g>
      {times(5, (at) => (
        <rect key={at} className={`fabric-bar fabric-bar-${at}`} x={49 + at * 8.5} y={21} width={5} height={15} rx={1.5} />
      ))}
      {times(5, (row) => (
        <g key={row} transform={`translate(15 ${48 + row * 15.5})`}>
          <rect className="fabric-bay" width={80} height={12.5} rx={2.5} />
          {times(6, (at) => (
            <rect key={at} className="fabric-jack" x={4 + at * 9.6} y={2.8} width={7.4} height={6.9} rx={1.2} />
          ))}
          <circle className={`fabric-led fabric-led-${(row * 2) % 3}`} cx={67.5} cy={6.25} r={2.1} />
          <circle className={`fabric-led fabric-led-${(row * 2 + 1) % 3}`} cx={74} cy={6.25} r={2.1} />
        </g>
      ))}
      <rect className="fabric-strip" x={15} y={130} width={80} height={4} rx={2} />
    </>
  );
}

function SlaveFront() {
  return (
    <>
      <rect className="fabric-plate" x={6} y={6} width={118} height={50} rx={5} />
      <circle className="fabric-screen" cx={32} cy={30} r={20} />
      <circle className="fabric-scope" cx={32} cy={30} r={13} />
      <circle className="fabric-scope" cx={32} cy={30} r={6.5} />
      <path className="fabric-sweep" d="M32 30L32 11A19 19 0 0 1 48.5 20.500Z" />
      <circle className="fabric-blip" cx={39} cy={22} r={2} />
      <rect className="fabric-screen" x={60} y={12} width={57} height={13} rx={3} />
      {times(8, (at) => (
        <rect key={at} className={`fabric-bar fabric-bar-${at % 5}`} x={64 + at * 6.3} y={15} width={3.8} height={7} rx={1} />
      ))}
      {times(5, (at) => (
        <rect key={at} className="fabric-jack" x={60 + at * 9.3} y={31} width={7.3} height={8} rx={1.3} />
      ))}
      <circle className="fabric-led fabric-led-0" cx={110} cy={35} r={2.3} />
      <circle className="fabric-led fabric-led-1" cx={116} cy={35} r={2.3} />
      <rect className="fabric-strip" x={60} y={46} width={57} height={3.5} rx={1.75} />
    </>
  );
}

function SwitchFront() {
  return (
    <>
      <rect className="fabric-plate" x={5} y={5} width={160} height={30} rx={4} />
      {times(24, (at) => (
        <rect key={at} className="fabric-jack" x={11 + (at % 12) * 8.2} y={at < 12 ? 9 : 18.5} width={6.4} height={7} rx={1} />
      ))}
      {times(2, (at) => (
        <rect key={at} className="fabric-jack" x={112} y={at ? 18.5 : 9} width={12} height={7} rx={1} />
      ))}
      <rect className="fabric-screen" x={130} y={9} width={30} height={16.5} rx={3} />
      <g transform="translate(145 17.2) scale(0.32)">
        <g className="fabric-on-screen">
          <Emblem kind="agent" />
        </g>
      </g>
      {times(3, (at) => (
        <circle key={at} className={`fabric-led fabric-led-${at}`} cx={134 + at * 11} cy={30} r={1.7} />
      ))}
      <rect className="fabric-strip" x={11} y={29} width={113} height={2.5} rx={1.25} />
    </>
  );
}

export function FrontArt({ kind }: { kind: FabricKind }) {
  return kind === "master" || kind === "standby" ? <TowerFront kind={kind} /> : kind === "slave" ? <SlaveFront /> : <SwitchFront />;
}

/** The small device beside a name in the legend and the panel, and on a node's own page. */
export function FabricSwatch({ kind, large }: { kind: FabricKind; large?: boolean }) {
  const [width, height] = kind === "master" || kind === "standby" ? [110, 150] : kind === "slave" ? [130, 62] : [170, 40];
  return (
    <span className={`fabric-swatch fabric-${kind}${large ? " fabric-swatch-large" : ""}`} aria-hidden="true">
      <svg viewBox={`-3 -3 ${width + 6} ${height + 6}`} focusable="false">
        <rect className="fabric-face-front" width={width} height={height} rx={9} />
        <FrontArt kind={kind} />
      </svg>
    </span>
  );
}
