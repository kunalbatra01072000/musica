import { transcribing } from '../lyrics/generate';
import { useRemixJob } from '../remix/job';
import { studioBusy } from '../studio/prepare';

/**
 * Something heavy is using the CPU and memory: Studio preparing a song or you singing, a song
 * being transcribed, or a remix being made. Background analysis waits for it to finish.
 */
export const heavyJobBusy = (): boolean =>
  studioBusy() || transcribing() || useRemixJob.getState().running;
