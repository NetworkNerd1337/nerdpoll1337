import { Fragment, useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { resolveTarget } from "../lib/docs";
import { guideHref } from "../lib/docsLinks";
import { parseMarkdown, type Block, type Inline } from "../lib/markdown";

type Place = { path: string; version: string };

/** A guide, drawn as React elements. Nothing in it is ever set as HTML. */
export function DocMarkdown({ markdown, path, version }: { markdown: string } & Place) {
  const blocks = useMemo(() => parseMarkdown(markdown), [markdown]);
  return useMemo(() => <>{drawBlocks(blocks, { path, version })}</>, [blocks, path, version]);
}

const drawBlocks = (blocks: Block[], place: Place, tight = false): ReactNode[] => blocks.map((block, index) => <Fragment key={index}>{drawBlock(block, place, tight)}</Fragment>);

function drawBlock(block: Block, place: Place, tight: boolean): ReactNode {
  switch (block.type) {
    case "heading": {
      const Heading = `h${block.level}` as "h1";
      return (
        <Heading id={block.id} tabIndex={-1}>
          {drawInline(block.children, place)}
        </Heading>
      );
    }
    case "paragraph":
      return tight ? drawInline(block.children, place) : <p>{drawInline(block.children, place)}</p>;
    case "code":
      return (
        <pre tabIndex={0}>
          <code>{block.text}</code>
        </pre>
      );
    case "quote":
      return <blockquote>{drawBlocks(block.blocks, place)}</blockquote>;
    case "list": {
      const items = block.items.map((item, index) => <li key={index}>{drawBlocks(item, place, block.tight)}</li>);
      return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case "table":
      return (
        <div className="docs-table" tabIndex={0} role="group" aria-label="Table">
          <table>
            <thead>
              <tr>
                {block.head.map((cell, column) => (
                  <th key={column}>{drawInline(cell, place)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, column) => (
                    <td key={column}>{drawInline(cell, place)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

const drawInline = (items: Inline[], place: Place): ReactNode[] => items.map((item, index) => <Fragment key={index}>{drawItem(item, place)}</Fragment>);

function drawItem(item: Inline, place: Place): ReactNode {
  switch (item.type) {
    case "text":
      return item.text;
    case "code":
      return <code>{item.text}</code>;
    case "strong":
      return <strong>{drawInline(item.children, place)}</strong>;
    case "em":
      return <em>{drawInline(item.children, place)}</em>;
    case "break":
      return <br />;
    case "image": {
      const target = resolveTarget(place.path, item.src);
      return target.kind === "image" ? <img src={target.src} alt={item.alt} /> : item.alt;
    }
    case "link":
      return drawLink(item.href, drawInline(item.children, place), place);
  }
}

function drawLink(href: string, children: ReactNode, { path, version }: Place): ReactNode {
  const target = resolveTarget(path, href, version);
  if (target.kind === "guide") return <Link to={`${guideHref(target.path)}${target.hash ? `#${target.hash}` : ""}`}>{children}</Link>;
  if (target.kind === "image") return <a href={target.src}>{children}</a>;
  if (target.kind === "none") return children;
  return (
    <a href={target.href} target="_blank" rel="noopener noreferrer" title="Opens outside NerdPoll">
      {children}
      <svg className="docs-outside" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M4 4h8v8" />
        <path d="M7 9 12 4" />
        <path d="M6 4H3v9h9v-3" />
      </svg>
      <span className="sr-only"> (opens outside NerdPoll)</span>
    </a>
  );
}
