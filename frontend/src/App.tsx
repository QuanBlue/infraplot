import { useQuery } from "@tanstack/react-query";
import { type ComponentType, Suspense, lazy } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { ApiError, api } from "./api/client";
import type { Me, Permission } from "./api/types";
import { Shell, useMenu } from "./components/Shell";
import { Button, Empty, Loading } from "./components/ui";
import { MeContext, useMe } from "./me";
import { Login, PendingStep } from "./pages/SignIn";

/** Screens load on demand, so the first one opens quickly. */
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) =>
  lazy(() => load().then((module) => ({ default: module[name] })));

const Landing = page(() => import("./pages/Landing"), "Landing");
const Overview = page(() => import("./pages/Overview"), "Overview");
const Servers = page(() => import("./pages/Servers"), "Servers");
const ServerDetail = page(() => import("./pages/ServerDetail"), "ServerDetail");
const ServerForm = page(() => import("./pages/ServerForm"), "ServerForm");
const Import = page(() => import("./pages/Import"), "Import");
const Ip = page(() => import("./pages/Ip"), "Ip");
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
  const location = useLocation();
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () =>
      api<Me>("GET", "/auth/me").catch((error) => {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }),
  });

  if (me.isPending) return <div className="app" />;
  if (me.data === undefined) {
    return (
      <main className="app auth">
        <Empty title="Chưa kết nối được tới máy chủ">
          <span>Dữ liệu của bạn không bị mất. Nếu thử lại vẫn lỗi, hãy báo cho nhóm IT.</span>
          <Button variant="primary" onClick={() => me.refetch()}>
            Thử lại
          </Button>
        </Empty>
      </main>
    );
  }
  if (me.data === null) {
    return (
      <Suspense fallback={<div className="app" />}>
        <Routes>
          <Route path="/" element={<Landing />} />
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
        <Route element={<Shell />}>
          <Route path="overview" element={<Screen of={Overview} />} />
          <Route path="servers" element={<Screen of={Servers} />} />
          <Route path="servers/new" element={<Screen of={ServerForm} key={location.key} />} />
          <Route path="servers/:id" element={<Screen of={ServerDetail} />} />
          <Route path="servers/:id/edit" element={<Screen of={ServerForm} />} />
          <Route path="import/:kind" element={<Screen of={Import} />} />
          <Route path="ip" element={<Screen of={Ip} need={["networks.view"]} />} />
          <Route path="projects" element={<Screen of={Projects} />} />
          <Route path="projects/:id" element={<Screen of={ProjectDetail} />} />
          <Route path="projects/:id/maps/:map" element={<Screen of={ServerMap} />} />
          <Route path="assets" element={<Screen of={Assets} need={["assets.view"]} />} />
          <Route path="assets/labels" element={<Screen of={AssetLabels} need={["assets.view"]} />} />
          <Route path="assets/inventories/:id" element={<Screen of={Inventory} need={["assets.view"]} />} />
          <Route path="assets/:id" element={<Screen of={Assets} need={["assets.view"]} />} />
          <Route path="my-assets" element={<Screen of={MyAssets} />} />
          <Route path="reports" element={<Screen of={Reports} />} />
          <Route path="lists" element={<Screen of={Lists} need={["servers.edit", "assets.edit"]} />} />
          <Route path="profile" element={<Screen of={Profile} />} />
          <Route path="users" element={<Screen of={Users} need="admin" />} />
          <Route path="system" element={<Screen of={System} need="admin" />} />
          <Route path="*" element={<Home />} />
        </Route>
      </Routes>
    </MeContext>
  );
}

/** `need` names who may open the screen: administrators, or anyone with one of the permissions. */
function Screen({ of: Page, need }: { of: ComponentType; need?: "admin" | Permission[] }) {
  const { can, isAdmin } = useMe();
  if (need && !(need === "admin" ? isAdmin : need.some(can))) {
    return (
      <section className="panel flex-1">
        <Empty title="Bạn chưa có quyền xem mục này">Nhờ quản trị viên cấp quyền nếu bạn cần dùng.</Empty>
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
  const [first] = useMenu();
  const { pathname } = useLocation();
  if (pathname === "/" || pathname === "/login") return <Navigate to={first?.[0] ?? "/profile"} replace />;
  return (
    <section className="panel flex-1">
      <Empty title="Không tìm thấy trang này">
        <a className="btn btn--primary" href="/">
          Về trang đầu
        </a>
      </Empty>
    </section>
  );
}
