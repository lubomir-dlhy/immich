export const petUpdateInterval = 10_000;

type Options = {
  /** Resolves to false when the results were busy and the check has to run again. */
  check: (assetIds: Set<string>) => Promise<boolean>;
};

export class PetSearchUpdates {
  #check: Options['check'];
  #assetIds: string[] = [];
  #hasNewEvents = false;
  #isImmediate = false;
  #isRunning = false;
  #isStopped = false;
  #endWait?: () => void;

  constructor({ check }: Options) {
    this.#check = check;
  }

  /** Hands the assets to the next check without starting one. */
  remember(assetIds: string[]) {
    this.#assetIds.push(...assetIds);
  }

  add(assetIds: string[], { immediate = false } = {}) {
    this.remember(assetIds);
    this.#hasNewEvents = true;
    if (immediate) {
      this.#isImmediate = true;
      this.#endWait?.();
    }
    if (!this.#isRunning) {
      void this.#run();
    }
  }

  stop() {
    this.#isStopped = true;
    this.#endWait?.();
  }

  // Pets are assigned shortly after their event, so a last check follows once events stop.
  async #run() {
    this.#isRunning = true;
    let isLastCheck = false;
    while (!this.#isStopped && (!isLastCheck || this.#hasNewEvents)) {
      isLastCheck = !this.#hasNewEvents;
      this.#hasNewEvents = false;
      this.#isImmediate = false;
      const assetIds = this.#assetIds;
      this.#assetIds = [];

      if (!(await this.#check(new Set(assetIds)))) {
        this.remember(assetIds);
        this.#hasNewEvents = true;
      }
      if ((!isLastCheck || this.#hasNewEvents) && !this.#isImmediate && !this.#isStopped) {
        await this.#wait();
      }
    }
    this.#isRunning = false;
  }

  #wait() {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, petUpdateInterval);
      this.#endWait = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}
