import type { ReactNode } from "react";

/**
 * Lightweight, strictly safe Markdown-to-React renderer for Agent & Companion
 * replies (`docs/BACKLOG.md` polish).
 *
 * Pure React elements — NEVER uses `dangerouslySetInnerHTML` or raw HTML parsing.
 * Supports:
 *  - Headings (`#`, `##`, `###`)
 *  - Bullet (`-`, `*`, `•`) and numbered (`1.`) lists
 *  - Inline `**bold**`, `*italic*`, and `` `inline code` ``
 */

const INLINE_TOKEN_RE = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  INLINE_TOKEN_RE.lastIndex = 0;
  let tokIdx = 0;

  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}_t${tokIdx++}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      out.push(
        <code key={key} className="agent-md-code mono">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      out.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      out.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      out.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    out.push(text.slice(lastIndex));
  }
  return out;
}

export function SafeMarkdown({ text }: { readonly text: string }) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let bIdx = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i++;
      continue;
    }

    // Heading (# / ## / ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push(
        <div key={`h_${bIdx++}`} className="agent-md-heading">
          {renderInline(headingMatch[2]!, `h${bIdx}`)}
        </div>,
      );
      i++;
      continue;
    }

    // Unordered list (- / * / •)
    if (/^(?:[-*•])\s+/.test(trimmed)) {
      const items: ReactNode[] = [];
      let itemIdx = 0;
      while (i < lines.length) {
        const lt = lines[i]!.trim();
        const lm = /^(?:[-*•])\s+(.+)$/.exec(lt);
        if (!lm) break;
        items.push(
          <li key={`ul_${bIdx}_${itemIdx++}`}>
            {renderInline(lm[1]!, `ul${bIdx}_${itemIdx}`)}
          </li>,
        );
        i++;
      }
      blocks.push(
        <ul key={`ul_${bIdx++}`} className="agent-md-list">
          {items}
        </ul>,
      );
      continue;
    }

    // Ordered list (1. / 2.)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: ReactNode[] = [];
      let itemIdx = 0;
      while (i < lines.length) {
        const lt = lines[i]!.trim();
        const lm = /^\d+\.\s+(.+)$/.exec(lt);
        if (!lm) break;
        items.push(
          <li key={`ol_${bIdx}_${itemIdx++}`}>
            {renderInline(lm[1]!, `ol${bIdx}_${itemIdx}`)}
          </li>,
        );
        i++;
      }
      blocks.push(
        <ol key={`ol_${bIdx++}`} className="agent-md-list is-ordered">
          {items}
        </ol>,
      );
      continue;
    }

    // Paragraph (coalesce contiguous non-empty, non-list, non-heading lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!.trim();
      if (
        cur.length === 0 ||
        /^(#{1,3})\s+/.test(cur) ||
        /^(?:[-*•])\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i++;
    }
    const paraKey = `p_${bIdx++}`;
    blocks.push(
      <p key={paraKey} className="agent-md-para">
        {paraLines.map((pl, idx) => (
          <span key={`${paraKey}_l${idx}`}>
            {idx > 0 && <br />}
            {renderInline(pl, `${paraKey}_l${idx}`)}
          </span>
        ))}
      </p>,
    );
  }

  return <div className="agent-md">{blocks}</div>;
}
