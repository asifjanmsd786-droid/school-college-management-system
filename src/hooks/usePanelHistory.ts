import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';

type PanelPageSetter<T extends string> = Dispatch<SetStateAction<T>>;

/**
 * Keeps in-panel navigation in the browser history so mobile Back returns to
 * the previous workspace page instead of leaving the whole application.
 */
export function usePanelHistory<T extends string>(
  panelId: string,
  activePage: T,
  setActivePage: PanelPageSetter<T>,
  onExitPanel: () => void,
) {
  const onExitRef = useRef(onExitPanel);
  const lastPageRef = useRef(activePage);
  const initialPageRef = useRef(activePage);
  const initialHistoryEntryRef = useRef(false);
  const suppressPushRef = useRef(false);

  onExitRef.current = onExitPanel;

  useEffect(() => {
    if (!initialHistoryEntryRef.current) {
      const previousState = window.history.state;
      const preservedState = previousState && typeof previousState === 'object' ? previousState : {};
      window.history.pushState(
        { ...preservedState, __sscPanelNavigation: true, __sscPanelId: panelId, __sscPanelPage: initialPageRef.current },
        '',
        window.location.href,
      );
      initialHistoryEntryRef.current = true;
    }

    const handlePopState = (event: PopStateEvent) => {
      const state = event.state as {
        __sscPanelNavigation?: boolean;
        __sscPanelId?: string;
        __sscPanelPage?: string;
      } | null;

      if (
        state?.__sscPanelNavigation &&
        state.__sscPanelId === panelId &&
        typeof state.__sscPanelPage === 'string'
      ) {
        suppressPushRef.current = true;
        lastPageRef.current = state.__sscPanelPage as T;
        setActivePage(state.__sscPanelPage as T);
        return;
      }

      onExitRef.current();
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [panelId, setActivePage]);

  useEffect(() => {
    if (lastPageRef.current === activePage) {
      if (suppressPushRef.current) suppressPushRef.current = false;
      return;
    }

    lastPageRef.current = activePage;
    if (suppressPushRef.current) {
      suppressPushRef.current = false;
      return;
    }

    const previousState = window.history.state;
    const preservedState = previousState && typeof previousState === 'object' ? previousState : {};
    window.history.pushState(
      { ...preservedState, __sscPanelNavigation: true, __sscPanelId: panelId, __sscPanelPage: activePage },
      '',
      window.location.href,
    );
  }, [activePage, panelId]);

  return useCallback(() => {
    const state = window.history.state as {
      __sscPanelNavigation?: boolean;
      __sscPanelId?: string;
    } | null;

    if (state?.__sscPanelNavigation && state.__sscPanelId === panelId) {
      window.history.back();
    } else {
      onExitRef.current();
    }
  }, [panelId]);
}
