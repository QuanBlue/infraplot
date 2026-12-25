import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import type { Me, NextStep, RecoveryCodes, TwoFactorSetup } from "../api/types";
import { Logo } from "../components/Icon";
import { signOut } from "../components/Shell";
import { Button, Field, Form, Secret, useField } from "../components/ui";

function Card({ title, note, children, wide }: { title: string; note?: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className="app auth">
      <main className={`panel enter flex w-full flex-col gap-5 p-8 ${wide ? "max-w-[560px]" : "max-w-[432px]"}`}>
        <Link to="/" className="flex items-center gap-2.5 font-semibold">
          <Logo size={24} />
          InfraPlot
        </Link>
        <div>
          <h1 className="!text-2xl !leading-8">{title}</h1>
          {note && <p className="text-muted">{note}</p>}
        </div>
        {children}
      </main>
    </div>
  );
}

export const useReloadMe = () => {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["me"] });
};

export function Login() {
  const client = useQueryClient();
  return (
    <Card title="Đăng nhập" note="Dùng email công ty và mật khẩu được cấp.">
      <Form
        submit="Tiếp tục"
        onSubmit={async (values) => client.setQueryData(["me"], await api<Me>("POST", "/auth/login", values))}
      >
        <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus />
        <Field label="Mật khẩu" name="password" type="password" autoComplete="current-password" required />
      </Form>
      <p className="text-muted">Quên mật khẩu? Nhờ quản trị viên cấp lại mật khẩu dùng một lần.</p>
    </Card>
  );
}

export function ChangePasswordForm({ onDone, actions }: { onDone: () => unknown; actions?: ReactNode }) {
  return (
    <Form
      submit="Đổi mật khẩu"
      actions={actions}
      onSubmit={async (values) => {
        await api("POST", "/auth/password", values);
        await onDone();
      }}
    >
      <Field label="Mật khẩu hiện tại" name="current_password" type="password" autoComplete="current-password" required />
      <Field
        label="Mật khẩu mới"
        name="new_password"
        type="password"
        autoComplete="new-password"
        hint="Ít nhất 12 ký tự, có chữ hoa, chữ thường và chữ số."
        required
      />
    </Form>
  );
}

function CodeField({ backup }: { backup?: boolean }) {
  const field = useField("code");
  return (
    <div className="form-field">
      <label htmlFor={field.id}>{backup ? "Mã khôi phục" : "Mã 6 số trong ứng dụng xác thực"}</label>
      <input
        key={String(backup)}
        {...field.props}
        className={`input otp-input ${backup ? "otp-input--text" : ""}`}
        inputMode={backup ? "text" : "numeric"}
        autoComplete="one-time-code"
        maxLength={backup ? 40 : 7}
        required
        autoFocus
        onInput={(event) => {
          // Nothing else to fill in, so six digits are enough to continue.
          if (!backup && /^\d{6}$/.test(event.currentTarget.value)) event.currentTarget.form?.requestSubmit();
        }}
      />
      {field.note}
    </div>
  );
}

export function TwoFactorForm({ onDone }: { onDone: () => unknown }) {
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  if (codes) {
    return (
      <div className="swap flex flex-col gap-4">
        <p>
          Lưu các mã khôi phục này ở nơi an toàn. Mỗi mã dùng được một lần khi bạn mất điện thoại, và{" "}
          <b>chúng sẽ không hiện lại</b>.
        </p>
        <Secret value={codes.join("\n")} />
        <Button variant="primary" onClick={onDone}>
          Tôi đã lưu các mã
        </Button>
      </div>
    );
  }
  if (!setup) {
    return (
      <Form
        submit="Tiếp tục"
        onSubmit={async (values) => setSetup(await api<TwoFactorSetup>("POST", "/auth/2fa/setup", values))}
      >
        <Field
          key="password"
          label="Nhập lại mật khẩu"
          name="current_password"
          type="password"
          autoComplete="current-password"
          required
        />
      </Form>
    );
  }
  return (
    <div className="swap flex flex-col gap-4">
      <p>Quét mã bằng ứng dụng xác thực như Google Authenticator hoặc Aegis, rồi nhập mã 6 số.</p>
      <div className="flex flex-wrap items-start gap-6">
        <img
          alt="Mã QR để thêm InfraPlot vào ứng dụng xác thực"
          className="size-46 rounded-[3px] border border-border bg-white"
          src={`data:image/svg+xml;utf8,${encodeURIComponent(setup.qr_svg)}`}
        />
        <details className="min-w-0 flex-1">
          <summary className="cursor-pointer text-muted">Không quét được?</summary>
          <p className="py-2">Nhập khóa này vào ứng dụng:</p>
          <Secret value={setup.secret} />
        </details>
      </div>
      <Form
        submit="Bật xác thực hai lớp"
        onSubmit={async (values) => setCodes((await api<RecoveryCodes>("POST", "/auth/2fa/enable", values)).codes)}
      >
        <CodeField />
      </Form>
    </div>
  );
}

export function PendingStep({ step }: { step: NextStep }) {
  const reload = useReloadMe();
  const [backup, setBackup] = useState(false);
  const leave = (
    <button type="button" className="link self-start" onClick={signOut}>
      Đăng nhập bằng tài khoản khác
    </button>
  );
  switch (step) {
    case "enter_code":
      return (
        <Card title="Xác thực hai lớp" note="Bước 2 trong 2.">
          <Form
            submit="Đăng nhập"
            onSubmit={async (values) => {
              await api("POST", "/auth/2fa/verify", values);
              await reload();
            }}
          >
            <CodeField backup={backup} />
          </Form>
          <div className="flex flex-wrap justify-between gap-x-4 gap-y-2">
            <button type="button" className="link" onClick={() => setBackup(!backup)}>
              {backup ? "Dùng mã trong ứng dụng" : "Dùng mã khôi phục"}
            </button>
            {leave}
          </div>
          <p className="text-muted">Mất cả điện thoại và mã khôi phục? Nhờ quản trị viên đặt lại xác thực hai lớp.</p>
        </Card>
      );
    case "change_password":
      return (
        <Card title="Đặt mật khẩu mới" note="Mật khẩu dùng một lần cần được thay trước khi tiếp tục.">
          <ChangePasswordForm onDone={reload} />
          {leave}
        </Card>
      );
    case "setup_two_factor":
      return (
        <Card title="Bật xác thực hai lớp" note="Tài khoản của bạn bắt buộc dùng xác thực hai lớp." wide>
          <TwoFactorForm onDone={reload} />
          {leave}
        </Card>
      );
  }
}
