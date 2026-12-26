import type { EngineCapabilities, SoughtTool } from '../../shared/types';

/**
 * What the page needs never changes, and is there at once. Finding the programs on this computer can take seconds,
 * so `show` is called again as they turn up. Only the first question can fail.
 */
export async function askCapabilities(show: (news: Partial<EngineCapabilities>) => void): Promise<void> {
  let looking: SoughtTool[] | undefined;
  while (!looking || looking.length > 0) {
    try {
      const r = await fetch(`/api/capabilities?waiting=${looking?.join(',') ?? ''}`);
      if (!r.ok) throw new Error(r.statusText);
      const news = (await r.json()) as Partial<EngineCapabilities>;
      looking = news.looking ?? [];
      show(news);
    } catch (err) {
      if (!looking) throw err;
      await new Promise((done) => setTimeout(done, 3000)); // the computer went to sleep, for example
    }
  }
}
