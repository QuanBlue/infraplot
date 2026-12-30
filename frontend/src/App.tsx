import { useQuery } from "@tanstack/react-query";
import { type ComponentType, Suspense, lazy, useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { ApiError, api } from "./api/client";
import type { AppAppearance, Me, Permission } from "./api/types";
import { Shell, useHomePath } from "./components/Shell";
import { Button, Empty, Loading } from "./components/ui";
import { applyAppearance } from "./lib/appearance";
import { useT } from "./lib/i18n";
import { MeContext, useMe } from "./me";
import { Login, PendingStep } from "./pages/SignIn";

const loaders: (() => Promise<unknown>)[] = [];

/** Screens load on demand, so the first one opens quickly. */
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => {
  loaders.push(load);
  return lazy(() => load().then((module) => ({ default: module[name] })));
};

const Landing = page(() => import("./pages/Landing"), "Landing");
const Overview = page(() => import("./pages/Overview"), "Overview");
const Servers = page(() => import("./pages/Servers"), "Servers");
const ServerDetail = page(() => import("./pages/ServerDetail"), "ServerDetail");
const ServerForm = page(() => import("./pages/ServerForm"), "ServerForm");
const Import = page(() => import("./pages/Import"), "Import");
const Ip = page(() => import("./pages/Ip"), "Ip");
const Domains = page(() => import("./pages/Domains"), "Domains");
const Vulnerabilities = page(() => import("./pages/Vulnerabilities"), "Vulnerabilities");
const Firewall = page(() => import("./pages/Firewall"), "Firewall");
const RuleReview = page(() => import("./pages/RuleReview"), "RuleReview");
const Projects = page(() => import("./pages/Projects"), "Projects");
const ProjectDetail = page(() => import("./pages/ProjectDetail"), "ProjectDetail");
const ServerMap = page(() => import("./pages/ServerMap"), "ServerMap");
const Assets = page(() => import("./pages/Assets"), "Assets");
const AssetLabels = page(() => import("./pages/AssetLabels"), "AssetLabels");
const Inventory = page(() => import("./pages/Inventory"), "Inventory");
const MyAssets = page(() => import("./pages/MyAssets"), "MyAssets");
const Reports = page(() => import("./pages/Reports"), "Reports");
const Lists = page(() => import("./pages/Lists"), "Lists");
const Users = page(() => import("./pages/Users"), "Users");
const System = page(() => import("./pages/System"), "System");
const Profile = page(() => import("./pages/Profile"), "Profile");

export function App() {
  const t = useT();
  const location = useLocation();
  useEffect(() => {
    void api<AppAppearance>("GET", "/settings/appearance")
      .then((settings) => applyAppearance(settings))
      .catch(() => undefined);
  }, []);
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () =>
      api<Me>("GET", "/auth/me").catch((error) => {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }),
  });

  // The other screens follow once the first one is up, so switching does not wait.
  const ready = !!me.data && !me.data.next_step;
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => loaders.forEach((load) => void load().catch(() => undefined)), 1500);
    return () => clearTimeout(timer);
  }, [ready]);

  if (me.isPending) return <Starting />;
  if (me.data === undefined) {
    return (
      <main className="app auth">
        <Empty title={t("Chưa kết nối được tới máy chủ", "Could not connect to the server")}>
          <span>
            {t(
              "Dữ liệu của bạn không bị mất. Nếu thử lại vẫn lỗi, hãy báo cho nhóm IT.",
              "Your data is safe. If retrying still fails, please contact your IT team.",
            )}
          </span>
          <Button variant="primary" onClick={() => me.refetch()}>
            {t("Thử lại", "Retry")}
          </Button>
        </Empty>
      </main>
    );
  }
  if (me.data === null) {
    return (
      <Suspense fallback={<Starting />}>
        <Routes>
          <Route path="/landing" element={<Landing />} />
          <Route path="*" element={<Login />} />
        </Routes>
      </Suspense>
    );
  }
  if (me.data.next_step) return <PendingStep step={me.data.next_step} />;

  return (
    <MeContext value={me.data}>
      <Routes>
        <Route path="about" element={<Suspense><Landing /></Suspense>} />
        <Route path="landing" element={<Suspense><Landing /></Suspense>} />
        <Route element={<Shell />}>
          <Route path="overview" element={<Screen of={Overview} />} />
          <Route path="servers" element={<Screen of={Servers} />} />
          <Route path="servers/new" element={<Screen of={ServerForm} key={location.key} />} />
          <Route path="servers/:id" element={<Screen of={ServerDetail} />} />
          <Route path="servers/:id/edit" element={<Screen of={ServerForm} />} />
          <Route path="import/:kind" element={<Screen of={Import} />} />
          <Route path="ip" element={<Screen of={Ip} need="ipam" />} />
          <Route path="domains" element={<Screen of={Domains} />} />
          <Route path="vulnerabilities" element={<Screen of={Vulnerabilities} />} />
          <Route path="vulnerabilities/:id" element={<Screen of={Vulnerabilities} />} />
          <Route path="firewall" element={<Screen of={Firewall} />} />
          <Route path="rule-review" element={<Screen of={RuleReview} />} />
          <Route path="projects" element={<Screen of={Projects} />} />
          <Route path="projects/:id" element={<Screen of={ProjectDetail} />} />
          <Route path="projects/:id/maps/:map" element={<Screen of={ServerMap} />} />
          <Route path="assets" element={<Screen of={Assets} need={["assets.view"]} />} />
          <Route path="assets/labels" element={<Screen of={AssetLabels} need={["assets.view"]} />} />
          <Route path="assets/inventories/:id" element={<Screen of={Inventory} need={["assets.view"]} />} />
          <Route path="assets/:id" element={<Screen of={Assets} need={["assets.view"]} />} />
          <Route path="my-assets" element={<Screen of={MyAssets} />} />
          <Route path="reports" element={<Screen of={Reports} />} />
          <Route path="lists" element={<Screen of={Lists} need={["projects.edit", "servers.edit", "assets.edit"]} />} />
          <Route path="profile" element={<Screen of={Profile} />} />
          <Route path="users" element={<Screen of={Users} need="admin" />} />
          <Route path="system" element={<Screen of={System} need="superadmin" />} />
          <Route path="*" element={<Home />} />
        </Route>
      </Routes>
    </MeContext>
  );
}

function Starting() {
  return (
    <main className="app auth">
      <Loading />
    </main>
  );
}

/** `need` names who may open the screen: administrators, or anyone with one of the permissions. */
function Screen({ of: Page, need }: { of: ComponentType; need?: "admin" | "superadmin" | "ipam" | Permission[] }) {
  const t = useT();
  const { can, isAdmin, isSuperAdmin, canViewIpam } = useMe();
  const allowed = !need || (need === "admin" ? isAdmin : need === "superadmin" ? isSuperAdmin : need === "ipam" ? canViewIpam() : need.some(can));
  if (!allowed) {
    return (
      <section className="panel flex-1">
        <Empty title={t("Bạn chưa có quyền xem mục này", "You don't have permission to view this page")}>
          {t("Nhờ quản trị viên cấp quyền nếu bạn cần dùng.", "Ask an administrator to grant access if you need it.")}
        </Empty>
      </section>
    );
  }
  return (
    <Suspense
      fallback={
        <section className="panel flex-1 p-4">
          <Loading />
        </section>
      }
    >
      <Page />
    </Suspense>
  );
}

function Home() {
  const t = useT();
  const home = useHomePath();
  const { pathname } = useLocation();
  if (pathname === "/" || pathname === "/login") {
    return home ? <Navigate to={home} replace /> : <section className="panel flex-1 p-4"><Loading /></section>;
  }
  return (
    <section className="panel flex-1">
      <Empty title={t("Không tìm thấy trang này", "Page not found")}>
        <a className="btn btn--primary" href="/">
          {t("Về trang đầu", "Go home")}
        </a>
      </Empty>
    </section>
  );
}
