import { useState, useRef, useEffect, useCallback } from 'react';
import { useDictionary } from '../components/dictionary/DictionaryContext';
import { invalidateAppConfig, loadAppConfig } from '../utils/appConfig';
import { createTranslationEngine } from '../utils/TranslationEngine.js';
import { createEngineAccess } from '../utils/EngineAccess';
import { extractErrorMessage } from '../utils/errorHelpers';
import { logger } from '../utils/logger';
import { yieldFrame } from '../utils/frameYield';

/**
 * One serialized init request: what to build from, how, and who waits for its outcome.
 * @typedef {{
 *   rawDictionaries: Object,
 *   options: { forceConfigReload?: boolean, activeProperNouns?: string[] },
 *   waiters: ((outcome: unknown) => void)[]
 * }} InitRequest
 */

/**
 * Manages the translation engine lifecycle: config load → dict wait → init → ready.
 *
 * Replaces the 6-condition gate + loadInitialConfig effect + engine init effect in
 * Translator.jsx. Phase transitions: 'loading' → 'ready' | 'error'.
 *
 * Returns:
 *   enginePhase     — 'loading' | 'ready' | 'error'
 *   engineRef       — ref to current engine instance (or null)
 *   engineAccess    — the one queue every translate call and every engine swap goes through
 *   engineVersion   — increments once per constructed engine; the cache-invalidation signal
 *   initError       — error message string when phase === 'error', else null
 *   destroyEngine   — () => Promise<void> — frees the engine once the call in flight finishes;
 *                     a no-op while an init runs
 *   reinitialize    — async (rawDictionaries, options) => EngineInitOutcome — config reload +
 *                     filtering internal; never rejects
 *
 * EngineInitOutcome is `{ ok: true } | { ok: false, error: string }`. Every init — the mount
 * one and each reinitialize — goes through one serializer: a request that arrives while an
 * init runs waits behind it, and requests that pile up collapse into one run with the
 * latest arguments (`forceConfigReload` is OR-ed, and an `activeProperNouns` handed over survives a
 * later request without one). All their callers get that run's outcome.
 *
 * @param {{ getVisibleTab: () => import('../types/ComponentTypes').TabId }} params - read when a
 *   translate call is made, for `engineAccess`'s ownership rule
 */
export function useTranslatorEngine({ getVisibleTab }) {
  const { dictionaries, isLoading, loadError } = useDictionary();

  const [enginePhase, setEnginePhase] = useState('loading');
  const [initError, setInitError] = useState(null);
  // Bumped once per successfully constructed engine. Consumers that cache translated
  // output keyed by dictionary state — the Reader's chunk cache — invalidate on a change:
  // nothing survives reinitialization, so a cached translation from the previous engine is
  // a translation against dictionaries that no longer exist.
  const [engineVersion, setEngineVersion] = useState(0);
  const [activeProperNounsFromConfig, setActiveProperNounsFromConfig] = useState(null);

  const engineRef = useRef(null);
  // Built here, beside the ref it reads, because the engine swap below takes a turn of it.
  const [engineAccess] = useState(() =>
    createEngineAccess({ getEngine: () => engineRef.current, getVisibleTab })
  );
  // True from a request's claim until the queue is drained; the gate effect reads it too.
  const isInitializingRef = useRef(false);
  // The request waiting behind the running init: { rawDictionaries, options, waiters }.
  /** @type {import('react').MutableRefObject<InitRequest | null>} */
  const queuedRequestRef = useRef(null);
  // Mirror of activeProperNounsFromConfig (the init gate's state), so a queued run never reads a
  // stale closure. Not exposed: it is the list the engine is built with, and the saved config
  // can move ahead of it until the next reload.
  const activeProperNounsRef = useRef(null);

  const adoptActiveProperNouns = useCallback((activeProperNouns) => {
    activeProperNounsRef.current = activeProperNouns;
    setActiveProperNounsFromConfig(activeProperNouns);
  }, []);

  /**
   * One init attempt: destroy outgoing engine (if any) → construct engine → initialize →
   * set phase/error. Resolves to the outcome and never rejects. Called only by the
   * serializer below, which owns the re-entrancy lock.
   *
   * Only one engine may exist at a time — the WASM pattern/number processors
   * are module-scope singletons, so a second live engine would silently share
   * state with the first. Destroying the outgoing engine before constructing
   * the replacement is what enforces that, not caller discipline.
   *
   * The swap is one `engineAccess.replace` turn: it starts only once the call in flight has
   * finished, and calls queued behind it run on the ready replacement. Destroying the engine
   * under a running call made that call's Phase 1 read disposed dictionaries, and the failures
   * switched patterns off with three toasts on most Reader book opens (2026-10-26).
   *
   * `initialize` gets `yieldFrame` too: it yields a frame between building the tries and the
   * WASM pattern processor, so the two halves of the build land in frames of their own (#128).
   */
  const runEngineInit = useCallback(
    (dictionaries, activeProperNouns) =>
      engineAccess.replace(async () => {
        try {
          if (engineRef.current) {
            try {
              engineRef.current.destroy();
            } catch (destroyError) {
              logger.error('Failed to destroy outgoing engine:', destroyError);
            }
          }
          engineRef.current = createTranslationEngine();
          await engineRef.current.initialize(dictionaries, { activeProperNouns, yieldFrame });
          setInitError(null);
          setEngineVersion((version) => version + 1);
          setEnginePhase('ready');
          return { ok: true };
        } catch (error) {
          logger.error('Failed to initialize engine:', error);
          const message = extractErrorMessage(error);
          setInitError(message);
          setEnginePhase('error');
          return { ok: false, error: message };
        }
      }),
    // engineRef is a ref (stable identity); setInitError/setEnginePhase are stable
    // setState functions, and engineAccess is built once.
    [engineAccess]
  );

  /**
   * One queued request: the list to build with (re-read from disk on `forceConfigReload`, or
   * the one the caller handed over), a frame, then the init. Never rejects.
   *
   * The frame comes after `enginePhase: 'loading'` is published and before the
   * `engineAccess.replace` turn, on every rebuild: the publish's renders and the config work
   * then never share a frame with the swap (#128).
   */
  const runRequest = useCallback(
    async ({ rawDictionaries, options }) => {
      const { forceConfigReload = false, activeProperNouns } = options;
      try {
        if (forceConfigReload) {
          invalidateAppConfig();
          const freshConfig = await loadAppConfig();
          adoptActiveProperNouns(freshConfig.engine.activeProperNouns);
        } else if (activeProperNouns) {
          adoptActiveProperNouns(activeProperNouns);
        }
        await yieldFrame();
        return await runEngineInit(
          rawDictionaries,
          activeProperNounsRef.current ?? ['properNouns']
        );
      } catch (error) {
        // Only the config reload can land here (runEngineInit reports its own failures):
        // a forceConfigReload failure still lands in initError/enginePhase, never throws.
        logger.error('Failed to reinitialize engine:', error);
        const message = extractErrorMessage(error);
        setInitError(message);
        setEnginePhase('error');
        return { ok: false, error: message };
      }
    },
    [runEngineInit, adoptActiveProperNouns]
  );

  /**
   * Initializes — or reinitializes — the engine. The one entry for every init, mount included.
   * Accepts raw (unfiltered) dictionaries. Handles config reload and proper-noun
   * filtering internally when forceConfigReload is true.
   *
   * Serialized: a call that arrives while an init runs waits behind it, and calls that pile
   * up collapse into one run with the latest dictionaries and options (forceConfigReload is
   * OR-ed, so a forced reload is never downgraded). Every waiting caller resolves with
   * that run's outcome. Never rejects.
   *
   * @param {Object} rawDictionaries
   * @param {Object} [options]
   * @param {boolean} [options.forceConfigReload=false] - Re-read config from disk; updates activeProperNounsFromConfig state
   * @param {string[]} [options.activeProperNouns] - The list the caller just wrote to config, adopted
   *   without re-reading it (`BookBindingStore`'s rebuild); `forceConfigReload` wins over it
   * @returns {Promise<{ok: true} | {ok: false, error: string}>}
   */
  const reinitialize = useCallback(
    (rawDictionaries, options = {}) =>
      new Promise((resolve) => {
        if (isInitializingRef.current) {
          const queued = queuedRequestRef.current;
          queuedRequestRef.current = {
            rawDictionaries,
            options: {
              ...options,
              forceConfigReload:
                Boolean(options.forceConfigReload) || Boolean(queued?.options.forceConfigReload),
              // A later request without a list must not drop the one an earlier caller wrote.
              activeProperNouns: options.activeProperNouns ?? queued?.options.activeProperNouns,
            },
            waiters: [...(queued?.waiters ?? []), resolve],
          };
          return;
        }
        // Claimed synchronously, so two calls in one tick cannot both start a run.
        isInitializingRef.current = true;
        (async () => {
          /** @type {InitRequest | null} */
          let request = { rawDictionaries, options, waiters: [resolve] };
          while (request) {
            setEnginePhase('loading');
            const outcome = await runRequest(request);
            request.waiters.forEach((waiter) => waiter(outcome));
            request = queuedRequestRef.current;
            queuedRequestRef.current = null;
          }
          isInitializingRef.current = false;
        })();
      }),
    [runRequest]
  );

  /**
   * Frees the live engine early — a reload calls this before it loads a second copy of
   * every dictionary. The destroy is one `engineAccess.replace` turn, like the swap in
   * `runEngineInit`: it waits for the engine call in flight, so a Reader chunk still running
   * when Cmd+R is pressed finishes on live dictionaries. Destroying it directly made that
   * chunk's Phase 1 read disposed dictionaries, and its failures toasted patterns off
   * (2026-11-30). Resolves once the engine is gone. Does nothing while an init runs: the engine in `engineRef` is then
   * half-built, and disposing it mid-`initialize` strands the init on a dead engine and
   * leaves `enginePhase` 'ready' over a null ref. Whatever requested that init, the reload
   * that called this has queued its own rebuild behind it, and `runEngineInit` destroys
   * the outgoing engine before constructing the replacement.
   */
  const destroyEngine = useCallback(async () => {
    if (isInitializingRef.current || !engineRef.current) return;
    await engineAccess.replace(async () => {
      // Read in the turn: what was live when the call was made may already be gone.
      if (!engineRef.current) return;
      try {
        engineRef.current.destroy();
        engineRef.current = null;
        logger.log('✅ Engine destroyed and cleared successfully');
      } catch (engineError) {
        logger.error('❌ Error clearing engine:', engineError);
      }
    });
  }, [engineAccess]);

  // Load config once on mount — replaces loadInitialConfig effect in Translator.jsx
  useEffect(() => {
    loadAppConfig()
      .then((config) => adoptActiveProperNouns(config.engine.activeProperNouns))
      .catch((err) => {
        logger.error('Failed to load initial configuration:', err);
        adoptActiveProperNouns(['properNouns']);
      });
  }, [adoptActiveProperNouns]);

  // Engine init state machine — replaces the 6-condition gate effect in Translator.jsx
  useEffect(() => {
    if (
      !isLoading &&
      !loadError &&
      activeProperNounsFromConfig !== null &&
      dictionaries &&
      enginePhase === 'loading' &&
      !isInitializingRef.current
    ) {
      reinitialize(dictionaries);
    }
  }, [isLoading, loadError, activeProperNounsFromConfig, dictionaries, enginePhase, reinitialize]);

  return {
    enginePhase,
    engineRef,
    engineAccess,
    engineVersion,
    initError,
    reinitialize,
    destroyEngine,
  };
}
