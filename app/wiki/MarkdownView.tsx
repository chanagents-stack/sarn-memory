"use client";

import type { ReactNode } from "react";
import styles from "./MarkdownView.module.css";

type MarkdownViewProps = {
  content: string;
  showTitle?: boolean;
  onWikiLink?: (target: string) => void;
};

const listPattern = /^[-*]\s+/;
const orderedPattern = /^\d+\.\s+/;

function renderInline(text: string, onWikiLink?: (target: string) => void): ReactNode[] {
  const tokens = text.split(/(\[\[[^\]]+\]\]|\*\*[^*]+\*\*|`[^`]+`|https?:\/\/[^\s)]+)/g);
  return tokens.map((token, index) => {
    if (!token) return null;

    if (token.startsWith("[[") && token.endsWith("]]")) {
      const inner = token.slice(2, -2);
      const [rawTarget, rawLabel] = inner.split("|");
      const target = rawTarget.trim();
      const label = (rawLabel ?? target.split("/").pop() ?? target).trim();
      return (
        <button
          key={`${token}-${index}`}
          type="button"
          className={styles.wikiLink}
          onClick={() => onWikiLink?.(target)}
          title={`เปิดหน้า ${target}`}
        >
          {label}
        </button>
      );
    }

    if (token.startsWith("**") && token.endsWith("**")) {
      return <strong key={`${token}-${index}`}>{token.slice(2, -2)}</strong>;
    }

    if (token.startsWith("`") && token.endsWith("`")) {
      return (
        <code key={`${token}-${index}`} className={styles.inlineCode}>
          {token.slice(1, -1)}
        </code>
      );
    }

    if (/^https?:\/\//.test(token)) {
      return (
        <span key={`${token}-${index}`} className={styles.url}>
          {token}
        </span>
      );
    }

    return <span key={`${token}-${index}`}>{token}</span>;
  });
}

function isBlockStart(line: string) {
  return (
    line.startsWith("#") ||
    line.startsWith("```") ||
    line.startsWith("> ") ||
    listPattern.test(line) ||
    orderedPattern.test(line)
  );
}

export default function MarkdownView({ content, onWikiLink, showTitle = false }: MarkdownViewProps) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (line.startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre key={`code-${key++}`} className={styles.codeBlock}>
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    if (line.startsWith("### ")) {
      blocks.push(
        <h4 key={`h4-${key++}`} className={styles.h4}>
          {renderInline(line.slice(4), onWikiLink)}
        </h4>,
      );
      i += 1;
      continue;
    }

    if (line.startsWith("## ")) {
      blocks.push(
        <h3 key={`h3-${key++}`} className={styles.h3}>
          {renderInline(line.slice(3), onWikiLink)}
        </h3>,
      );
      i += 1;
      continue;
    }

    if (line.startsWith("# ")) {
      if (showTitle) blocks.push(
        <h2 key={`title-${key++}`}>{renderInline(line.slice(2), onWikiLink)}</h2>,
      );
      i += 1;
      continue;
    }

    if (listPattern.test(line)) {
      const items: string[] = [];
      while (i < lines.length && listPattern.test(lines[i])) {
        items.push(lines[i].replace(listPattern, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${key++}`} className={styles.ul}>
          {items.map((item, itemIndex) => (
            <li key={`${item}-${itemIndex}`}>{renderInline(item, onWikiLink)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (orderedPattern.test(line)) {
      const items: string[] = [];
      while (i < lines.length && orderedPattern.test(lines[i])) {
        items.push(lines[i].replace(orderedPattern, ""));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${key++}`} className={styles.ol}>
          {items.map((item, itemIndex) => (
            <li key={`${item}-${itemIndex}`}>{renderInline(item, onWikiLink)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    if (line.startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].startsWith("> ")) {
        quoteLines.push(lines[i].slice(2));
        i += 1;
      }
      blocks.push(
        <blockquote key={`quote-${key++}`} className={styles.blockquote}>
          {quoteLines.map((quoteLine, quoteIndex) => (
            <p key={quoteIndex}>{renderInline(quoteLine, onWikiLink)}</p>
          ))}
        </blockquote>,
      );
      continue;
    }

    const paragraphLines: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      paragraphLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`p-${key++}`} className={styles.p}>
        {renderInline(paragraphLines.join(" "), onWikiLink)}
      </p>,
    );
  }

  return <div className={styles.prose}>{blocks}</div>;
}
