import { Fragment, type ReactNode } from 'react';

/** Render the inline link syntax used by approved page copy. */
export function InlineCopy({text}: {text?: string}) {
  if (!text) return null;
  const nodes: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(/\[([^\]\n]+)\]\(((?:\/(?!\/)|https?:\/\/)[^\s)]+|\/)\)/g)) {
    const index = match.index!;
    nodes.push(<Fragment key={index}>{text.slice(end,index)}<a href={match[2]}>{match[1]}</a></Fragment>);
    end = index + match[0].length;
  }
  return <>{nodes}{text.slice(end)}</>;
}
