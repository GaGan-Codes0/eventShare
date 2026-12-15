import { useState } from 'react';

/**
 * Props for a RefreshControl that spins only while the person's own pull is loading.
 *
 * Never pass a query's `isRefetching` as `refreshing`: queries also refetch by themselves (coming
 * back to the app, a live update), and iOS then opens the spinner without a pull and can leave it
 * stuck, pushing the page down.
 */
export function usePullToRefresh(refresh: () => Promise<unknown>[]) {
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = () => {
    setRefreshing(true);
    void Promise.allSettled(refresh()).then(() => setRefreshing(false));
  };
  return { refreshing, onRefresh };
}
