import { DeniedPanel, deniedStateFromQuery } from '../../src/client/denied-panel.ts';

type DeniedPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Denied page (WF-2.2). Thin: the state comes from deniedStateFromQuery; no query value is rendered. */
export default async function DeniedPage({ searchParams }: DeniedPageProps) {
  const query = await searchParams;
  return <DeniedPanel state={deniedStateFromQuery(query)} />;
}
