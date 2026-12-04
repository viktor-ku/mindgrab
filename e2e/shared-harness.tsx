import { QueryClientProvider } from "@tanstack/solid-query";
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/solid-router";
import { type Accessor, Show } from "solid-js";
import { render } from "solid-js/web";
import { queryClient } from "../webapp/src/query-client";
import { SharedProject } from "../webapp/src/SharedProject";
import "../webapp/src/index.css";

// The shared view's route as the app declares it, with its address in the
// hash, so Back, Forward and a reload walk the browser's own history. Tests
// answer the share link requests themselves.
const root = createRootRoute({ component: Outlet });
const shared = createRoute({
  getParentRoute: () => root,
  path: "/s/$token",
  component: () => {
    // The registered router is the editor's (app-router.ts), which has no
    // such route, so the params are typed here.
    const params = useParams({ strict: false }) as Accessor<{ token?: string }>;
    return (
      <Show when={params().token} keyed>
        {(token) => <SharedProject token={token} />}
      </Show>
    );
  },
});
const router = createRouter({
  routeTree: root.addChildren([shared]),
  history: createHashHistory(),
});

// A live socket that never reports a change, so the view does not poll.
class Socket {
  onopen?: () => void;
  onclose?: (event: { code: number }) => void;
  onmessage?: (event: MessageEvent) => void;
  constructor() {
    queueMicrotask(() => this.onopen?.());
  }
  close() {}
}
window.WebSocket = Socket as unknown as typeof WebSocket;

render(
  () => (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  ),
  document.getElementById("root") as HTMLElement,
);
