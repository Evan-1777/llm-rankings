import { lazy, Suspense, useEffect, type ReactNode } from "react";
import {
  createBrowserRouter,
  isRouteErrorResponse,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigate,
  useRouteError,
} from "react-router-dom";
import { Button } from "./components/Button";
import { Header } from "./components/Header";
import { PageHeading } from "./components/PageHeading";
import { EmptyState, PageLoading } from "./components/States";
import { ToastProvider } from "./components/Toast";
import { ConfirmProvider } from "./components/Confirm";
import { useDocumentTitle } from "./lib/useDocumentTitle";
import { DisplayPreferencesProvider, useDisplayPreferences } from "./preferences/DisplayPreferences";
import { Rankings } from "./pages/Rankings";
import { RequireAdmin } from "./session/RequireAdmin";
import { SessionProvider, useSession } from "./session/SessionProvider";
import "./styles/public.css";
import styles from "./App.module.css";

const Compare = lazy(() => import("./pages/Compare").then((m) => ({ default: m.Compare })));
const DimensionAxis = lazy(() => import("./pages/DimensionAxis").then((m) => ({ default: m.DimensionAxis })));
const Login = lazy(() => import("./pages/Login").then((m) => ({ default: m.Login })));
const Maintenance = lazy(() => import("./pages/Maintenance").then((m) => ({ default: m.Maintenance })));
const ModelDetail = lazy(() => import("./pages/ModelDetail").then((m) => ({ default: m.ModelDetail })));
const Settings = lazy(() => import("./pages/Settings").then((m) => ({ default: m.Settings })));
const Workbench = lazy(() => import("./pages/Workbench").then((m) => ({ default: m.Workbench })));

function LazyPage({ children }: { children: ReactNode }) {
  return <Suspense fallback={<BootLoading />}>{children}</Suspense>;
}

function ScrollToTop() {
  const location = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [location.pathname]);
  return null;
}

function BootLoading() {
  return (
    <main id="main" className="shell page-enter">
      <PageLoading label="正在加载站点" />
    </main>
  );
}

function RootLayout() {
  const location = useLocation();
  const { maintenanceMode, loading: displayLoading } = useDisplayPreferences();
  const { authenticated, loading: sessionLoading } = useSession();
  const isLogin = location.pathname === "/login";
  const isPublic =
    location.pathname === "/" ||
    location.pathname.startsWith("/models/") ||
    location.pathname === "/compare" ||
    location.pathname === "/settings" ||
    location.pathname === "/workbench" ||
    location.pathname.startsWith("/workbench/") ||
    (import.meta.env.DEV && location.pathname.startsWith("/__demo/"));

  if (!isLogin && displayLoading) return <BootLoading />;
  if (maintenanceMode && !isLogin) {
    if (sessionLoading) return <BootLoading />;
    if (!authenticated) {
      return (
        <LazyPage>
          <Maintenance />
        </LazyPage>
      );
    }
  }

  return (
    <div data-surface={isPublic ? "public" : undefined}>
      <a className="skip-link" href="#main">
        跳到主要内容
      </a>
      <Header />
      <main id="main">
        <ScrollToTop />
        <Outlet />
      </main>
    </div>
  );
}

function NotFound() {
  useDocumentTitle("页面不存在");
  const navigate = useNavigate();
  return (
    <div className="shell page-enter">
      <PageHeading kicker="404 / 未找到" title="页面不存在" />
      <EmptyState title="没有找到这个地址" text="链接可能已经失效，或模型已被移除。">
        <Button variant="primary" onClick={() => navigate("/")}>
          返回排行
        </Button>
      </EmptyState>
    </div>
  );
}

function RouteError() {
  useDocumentTitle("页面出错");
  const error = useRouteError();
  const message = isRouteErrorResponse(error) ? "页面无法加载。" : "页面渲染时发生错误。";
  return (
    <div className="shell page-enter">
      <PageHeading kicker="错误 / 500" title="页面出错" />
      <EmptyState title="未能完成这次请求" text={message}>
        <Button variant="primary" onClick={() => window.location.reload()}>
          重新加载
        </Button>
        <Button onClick={() => window.location.assign("/")}>返回排行</Button>
      </EmptyState>
    </div>
  );
}

const demoRoutes = import.meta.env.DEV
  ? (() => {
      const ExportDemo = lazy(() => import("./pages/ExportDemo").then((m) => ({ default: m.ExportDemo })));
      return [
        { path: "/__demo/board", element: <Rankings /> },
        { path: "/__demo/axis", element: <Rankings /> },
        { path: "/__demo/detail/:slug", element: <LazyPage><ModelDetail /></LazyPage> },
        { path: "/__demo/compare", element: <LazyPage><Compare /></LazyPage> },
        { path: "/__demo/settings", element: <LazyPage><Settings /></LazyPage> },
        { path: "/__demo/workbench", element: <LazyPage><Workbench /></LazyPage> },
        { path: "/__demo/workbench/dimensions/:dimensionId", element: <LazyPage><DimensionAxis /></LazyPage> },
        { path: "/__demo/export/board", element: <LazyPage><ExportDemo kind="board" /></LazyPage> },
        { path: "/__demo/export/axis", element: <LazyPage><ExportDemo kind="axis" /></LazyPage> },
        { path: "/__demo/export/scorecard-project", element: <LazyPage><ExportDemo kind="scorecard-project" /></LazyPage> },
        { path: "/__demo/export/scorecard-google", element: <LazyPage><ExportDemo kind="scorecard-google" /></LazyPage> },
      ];
    })()
  : [];

const router = createBrowserRouter([
  {
    element: <RootLayout />,
    errorElement: (
      <div className={styles.errorShell}>
        <RouteError />
      </div>
    ),
    children: [
      { path: "/", element: <Rankings /> },
      { path: "/models/:slug", element: <LazyPage><ModelDetail /></LazyPage> },
      { path: "/compare", element: <LazyPage><Compare /></LazyPage> },
      { path: "/login", element: <LazyPage><Login /></LazyPage> },
      ...demoRoutes,
      {
        path: "/workbench",
        element: (
          <RequireAdmin>
            <LazyPage><Workbench /></LazyPage>
          </RequireAdmin>
        ),
      },
      {
        path: "/workbench/dimensions/:dimensionId",
        element: (
          <RequireAdmin>
            <LazyPage><DimensionAxis /></LazyPage>
          </RequireAdmin>
        ),
      },
      {
        path: "/settings",
        element: (
          <RequireAdmin>
            <LazyPage><Settings /></LazyPage>
          </RequireAdmin>
        ),
      },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

export function App() {
  return (
    <SessionProvider>
      <ToastProvider>
        <DisplayPreferencesProvider>
          <ConfirmProvider>
            <RouterProvider router={router} />
          </ConfirmProvider>
        </DisplayPreferencesProvider>
      </ToastProvider>
    </SessionProvider>
  );
}
