import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { Login, PendingStep, TwoFactorForm } from "../pages/SignIn";
import { AccountDelivery } from "./AccountMail";
import { groupMailLogs } from "./MailLogs";
import type { AccountWithPassword, MailLog } from "../api/types";

test("login request is sent to review, email challenge is opt-in and keeps app codes available", async () => {
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetcher = vi.fn(async (_url: string, options: RequestInit) =>
    options.method === "GET" ? Response.json(true) : new Response(null, { status: 204 }),
  );
  vi.stubGlobal("fetch", fetcher);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const client = new QueryClient();
  const render = (page: React.ReactNode) =>
    act(() =>
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={client}>{page}</QueryClientProvider>
        </MemoryRouter>,
      ),
    );
  const find = (name: RegExp) => Array.from(box.querySelectorAll("button")).find((el) => name.test(el.textContent ?? ""))!;
  try {
    render(<Login />);
    act(() => find(/Contact an administrator|Liên hệ quản trị viên/).click());
    const form = box.querySelector("form") as HTMLFormElement;
    const setVal = (sel: string, val: string) => {
      const el = form.querySelector<HTMLInputElement>(sel)!;
      const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      proto.call(el, val);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    act(() => {
      setVal("[name=username]", "example");
      setVal("[name=email]", "example@example.org");
    });
    await act(async () => form.requestSubmit());
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/auth/requests");
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1].body))).toMatchObject({
      kind: "password_reset",
      username: "example",
      email: "example@example.org",
    });
    render(<PendingStep step="enter_code" />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(fetcher.mock.calls.at(-1)?.[1].method).toBe("GET");
    await act(async () => find(/Send code via email|Gửi mã qua email/).click());
    expect(fetcher.mock.calls.at(-1)?.[0]).toBe("/api/v1/auth/2fa/email");
    expect(fetcher.mock.calls.at(-1)?.[1].method).toBe("POST");
    expect(find(/Resend|Gửi lại/).disabled).toBe(true);
    act(() => find(/Use authenticator app code|Dùng mã ứng dụng xác thực/).click());
    expect(find(/Use a recovery code|Dùng mã khôi phục/)).toBeTruthy();

    // Typing all 6 digits automatically triggers /auth/2fa/verify without clicking Verify.
    const otpInputs = Array.from(box.querySelectorAll<HTMLInputElement>("input.auth-otp-box"));
    expect(otpInputs).toHaveLength(6);
    const setDigit = (el: HTMLInputElement, val: string) => {
      const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      proto.call(el, val);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      "207449".split("").forEach((digit, idx) => setDigit(otpInputs[idx]!, digit));
      await Promise.resolve();
    });
    const verifyCalls = fetcher.mock.calls.filter(([url]) => url === "/api/v1/auth/2fa/verify");
    expect(verifyCalls).toHaveLength(1);
    expect(JSON.parse(String(verifyCalls[0]?.[1].body))).toEqual({ code: "207449", email: false });

    const result = {
      account: { name: "Example", email: "example@example.org", username: "example" },
      email_sent: true,
      one_time_password: "temporary-example",
    } as AccountWithPassword;
    render(<AccountDelivery result={result} close={() => {}} />);
    expect(box.textContent).not.toContain(result.one_time_password);
    render(<AccountDelivery result={{ ...result, email_sent: false }} close={() => {}} />);
    expect(box.textContent).toContain(result.one_time_password);
  } finally {
    act(() => root.unmount());
    client.clear();
    box.remove();
    HTMLDialogElement.prototype.showModal = original;
    vi.unstubAllGlobals();
  }
});

test("TwoFactorForm finishes auto-setup even after parent clears initialPassword", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resolveSetup!: (res: Response) => void;
  const fetcher = vi.fn(
    (_url: string, _options?: RequestInit) =>
      new Promise<Response>((resolve) => {
        resolveSetup = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  function Wrapper() {
    const [pw, setPw] = useState<string | null>("NewPassword123!");
    return <TwoFactorForm onDone={() => {}} initialPassword={pw} onConsumeInitialPassword={() => setPw(null)} />;
  }
  try {
    act(() => root.render(<Wrapper />));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/auth/2fa/setup");
    await act(async () => {
      resolveSetup(Response.json({ secret: "JBSWY3DPEHPK3PXP", qr_svg: "<svg></svg>" }));
      await Promise.resolve();
    });
    expect(box.textContent).toContain("JBSWY3DPEHPK3PXP");
    expect(box.querySelector("img")).toBeTruthy();
  } finally {
    act(() => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

test("groupMailLogs aggregates multi-recipient request batches and preserves partial status", () => {
  const logs: MailLog[] = [
    {
      id: "1",
      created_at: "2026-12-29T10:00:00Z",
      mailbox_id: "mb1",
      recipient: "admin1@example.org",
      kind: "request",
      error: null,
      subject: "Yêu cầu tài khoản mới · @thongnm1",
      sender_email: "noreply@example.org",
      actor_name: "",
      batch_id: "batch-1",
    },
    {
      id: "2",
      created_at: "2026-12-29T10:00:01Z",
      mailbox_id: "mb1",
      recipient: "admin2@example.org",
      kind: "request",
      error: "SMTP 550 mailbox unavailable",
      subject: "Yêu cầu tài khoản mới · @thongnm1",
      sender_email: "noreply@example.org",
      actor_name: "",
      batch_id: "batch-1",
    },
    {
      id: "3",
      created_at: "2026-12-29T10:05:00Z",
      mailbox_id: "mb1",
      recipient: "thongnm1@example.org",
      kind: "account_created",
      error: null,
      subject: "Tài khoản mới · @thongnm1",
      sender_email: "admin@example.org",
      actor_name: "quantn",
      batch_id: null,
    },
  ];
  const grouped = groupMailLogs(logs);
  expect(grouped).toHaveLength(2);
  expect(grouped[0]).toMatchObject({
    status: "partial",
    sentCount: 1,
    failedCount: 1,
    subject: "Yêu cầu tài khoản mới · @thongnm1",
  });
  expect(grouped[0]?.recipients).toHaveLength(2);
  expect(grouped[1]).toMatchObject({
    status: "sent",
    actor_name: "quantn",
    primaryRecipient: "thongnm1@example.org",
    primarySender: "admin@example.org",
  });
});
