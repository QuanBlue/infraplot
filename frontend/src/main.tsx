import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider, createBrowserRouter } from "react-router";
import { App } from "./App";
import { ApiError } from "./api/client";
import { TooltipLayer } from "./components/Tooltip";
import "./index.css";

/** The session ended or a new sign-in step appeared, so ask the server what comes next. */
const SIGN_IN_CODES = [
  "unauthenticated",
  "two_factor_required",
  "two_factor_setup_required",
  "password_change_required",
];
const onError = (error: unknown) => {
  if (error instanceof ApiError && SIGN_IN_CODES.includes(error.code)) {
    void client.invalidateQueries({ queryKey: ["me"] });
  }
};

const client: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      retry: (count, error) => count < 2 && error instanceof ApiError && (error.status === 0 || error.status >= 500),
    },
  },
});

// A data router lets the map warn before unsaved changes are lost.
const router = createBrowserRouter([{ path: "*", element: <App /> }]);

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <TooltipLayer />
    </QueryClientProvider>
  </StrictMode>,
);
