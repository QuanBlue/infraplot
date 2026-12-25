import { useMemo, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import { type Saved, useInternetLinks, useIps, useNetworks, usePrefixes, useRefresh, useServers } from "../api/queries";
import type { InternetLink, IpRow, Network, Prefix } from "../api/types";
import { RecordDialog } from "../components/RecordDialog";
import { toast } from "../components/toast";
import { ActionButton, Button, CopyButton, Dialog, Empty, Field, Form, Loaded, Panel, Row, SelectField, Status, order } from "../components/ui";
import { matches, number } from "../lib/format";
import { contains, format, parse, range } from "../lib/ip";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";

/** Larger ranges are listed instead of drawn cell by cell. */
const MAX_CELLS = 1022;
const FULL = 0.8;

type Editing =
  | { kind: "network"; record: Saved<Network> | null }
  | { kind: "prefix"; record: Saved<Prefix> | null }
  | { kind: "link"; record: Saved<InternetLink> | null };

export function Ip() {
  const { can } = useMe();
  const editable = can("networks.edit");
  const networks = useNetworks();
  const prefixes = usePrefixes();
  const ips = useIps();
  const links = useInternetLinks();
  const [chosen, setChosen] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [query, setQuery] = useState("");

  const used = useMemo(() => {
    const map = new Map<string, IpRow[]>();
    for (const prefix of prefixes.data ?? []) {
      map.set(
        prefix.id,
        (ips.data ?? []).filter((ip) => ip.network_id === prefix.network_id && contains(prefix.cidr, ip.address)),
      );
    }
    return map;
  }, [prefixes.data, ips.data]);
  const covered = new Set([...used.values()].flat().map((ip) => ip.id));
  const loose = (ips.data ?? []).filter((ip) => !covered.has(ip.id));
  const networkName = (id: string) => networks.data?.find((network) => network.id === id)?.name ?? "";
  const shown = (prefixes.data ?? []).filter((prefix) => matches(query, prefix.cidr, prefix.note, networkName(prefix.network_id), prefix.vlan ? `vlan ${prefix.vlan}` : ""));
  const current = shown.find((prefix) => prefix.id === chosen) ?? shown[0];

  return (
    <Panel className="!gap-6 !px-6 !py-5">
      <div className="cluster">
        <div className="flex-1">
          <h1>IP</h1>
          <p className="text-muted">
            {ips.data && prefixes.data && `${number(ips.data.length)} IP đang dùng trong ${prefixes.data.length} dải mạng`}
          </p>
        </div>
        <input
          className="input !w-[220px]"
          type="search"
          aria-label="Lọc dải mạng"
          placeholder="Dải IP, tên hoặc VLAN"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {editable && (
          <>
            <Button onClick={() => setEditing({ kind: "network", record: null })}>Thêm vùng mạng</Button>
            <Button variant="primary" disabled={!networks.data?.length} onClick={() => setEditing({ kind: "prefix", record: null })}>
              Thêm dải mạng
            </Button>
          </>
        )}
      </div>
      <Loaded query={prefixes}>
        {() =>
          shown.length ? (
            <div className="overflow-x-auto">
              <table className="table min-w-[720px]">
                <thead>
                  <tr>
                    <th className="w-[17%] max-[760px]:!w-[21%]">Dải mạng</th>
                    <th>Tên</th>
                    <th className="w-[15%]">Vùng mạng</th>
                    <th className="w-[8%]">VLAN</th>
                    <th className="w-[25%]">Đã dùng</th>
                    <th className="w-[10%]">Còn trống</th>
                    <th className="w-[12%]">
                      <span className="sr-only">Cảnh báo</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((prefix, index) => {
                    const count = used.get(prefix.id)?.length ?? 0;
                    const usable = range(prefix.cidr)?.usable;
                    const share = usable ? count / usable : 0;
                    return (
                      <tr
                        key={prefix.id}
                        data-href=""
                        style={order(index)}
                        className={prefix.id === current?.id ? "is-selected" : ""}
                        onClick={() => setChosen(prefix.id)}
                      >
                        <th>
                          <button type="button" className="mono cursor-pointer !font-medium">
                            {prefix.cidr}
                          </button>
                        </th>
                        <td title={prefix.note}>{prefix.note}</td>
                        <td>{networkName(prefix.network_id)}</td>
                        <td className="mono">{prefix.vlan}</td>
                        <td>
                          <span className="flex items-center gap-2.5">
                            <span className={`meter flex-1 ${share >= FULL ? "meter--high" : ""}`}>
                              <i style={{ width: `${Math.min(100, share * 100)}%` }} />
                            </span>
                            <span className="w-[74px] tabular-nums">
                              {count}
                              {usable !== undefined && ` / ${number(usable)}`}
                            </span>
                          </span>
                        </td>
                        <td className="tabular-nums">{usable !== undefined && number(usable - count)}</td>
                        <td>{share >= FULL && <Status tone="warn">Gần đầy</Status>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : query ? (
            <Empty title="Không có dải mạng nào khớp">
              <Button onClick={() => setQuery("")}>Xóa bộ lọc</Button>
            </Empty>
          ) : (
            <Empty title="Chưa có dải mạng nào">
              {editable && (
                <span>
                  Tạo vùng mạng trước, ví dụ "Văn phòng" hoặc "VPC production". Sau đó thêm từng dải IP của vùng đó để thấy IP trống.
                </span>
              )}
            </Empty>
          )
        }
      </Loaded>
      {current && ips.data && (
        <Addresses
          key={current.id}
          prefix={current}
          network={networkName(current.network_id)}
          ips={used.get(current.id) ?? []}
          editable={editable}
          onEdit={() => setEditing({ kind: "prefix", record: current })}
        />
      )}
      {loose.length > 0 && (
        <section>
          <h2>IP chưa thuộc dải nào</h2>
          <p className="pb-2 text-muted">Thêm dải mạng tương ứng để thấy IP trống của dải đó.</p>
          <IpTable ips={loose} />
        </section>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-x-10 gap-y-6">
        <section>
          <h2 className="pb-1">Vùng mạng</h2>
          <p className="pb-1 text-muted">Trong một vùng, mỗi IP chỉ dùng một lần. Các vùng tách biệt có thể trùng IP.</p>
          {networks.data?.map((network) => (
            <div key={network.id} className="field-row items-center">
              <span className="!text-text">
                {network.name} <span className="text-muted">{network.note}</span>
              </span>
              {editable ? (
                <Button small onClick={() => setEditing({ kind: "network", record: network })}>
                  Sửa
                </Button>
              ) : (
                <span />
              )}
            </div>
          ))}
        </section>
        <section>
          <div className="cluster pb-1">
            <h2 className="flex-1">Đường internet</h2>
            {editable && (
              <Button small onClick={() => setEditing({ kind: "link", record: null })}>
                Thêm
              </Button>
            )}
          </div>
          {links.data?.map((link) => (
            <div key={link.id} className="cluster border-b border-border py-2">
              <span className="min-w-0 flex-1">
                <b>{link.name}</b> <span className="text-muted">{[link.provider, link.bandwidth].filter(Boolean).join(", ")}</span>
                <br />
                <span className="mono [overflow-wrap:anywhere]">{link.public_ips}</span>
                {link.note && <span className="block text-muted">{link.note}</span>}
              </span>
              {editable && (
                <Button small onClick={() => setEditing({ kind: "link", record: link })}>
                  Sửa
                </Button>
              )}
            </div>
          ))}
          {links.data?.length === 0 && <p className="text-muted">Ghi lại nhà mạng, băng thông và IP public để tra khi mất mạng.</p>}
        </section>
      </div>

      {editing?.kind === "network" && (
        <RecordDialog<Network>
          path="networks"
          title={editing.record ? "Sửa vùng mạng" : "Thêm vùng mạng"}
          record={editing.record}
          onClose={() => setEditing(null)}
          toInput={({ name = "", note = "" }) => ({ name, note })}
        >
          <Field label="Tên" name="name" defaultValue={editing.record?.name} placeholder="vd: Văn phòng, VPC production" required maxLength={100} autoFocus />
          <Field label="Ghi chú" name="note" defaultValue={editing.record?.note} />
        </RecordDialog>
      )}
      {editing?.kind === "prefix" && (
        <RecordDialog<Prefix>
          path="prefixes"
          title={editing.record ? "Sửa dải mạng" : "Thêm dải mạng"}
          record={editing.record}
          onClose={() => setEditing(null)}
          toInput={({ network_id = "", cidr = "", vlan, gateway, note = "" }) => ({
            network_id,
            cidr,
            vlan: vlan ? Number(vlan) : null,
            gateway: gateway?.trim() || null,
            note,
          })}
        >
          <SelectField label="Vùng mạng" name="network_id" defaultValue={editing.record?.network_id ?? current?.network_id} required>
            {networks.data?.map((network) => (
              <option key={network.id} value={network.id}>
                {network.name}
              </option>
            ))}
          </SelectField>
          <Field label="Dải IP" name="cidr" className="mono" defaultValue={editing.record?.cidr} placeholder="10.20.20.0/24" required autoFocus />
          <Field label="Tên" name="note" defaultValue={editing.record?.note} placeholder="vd: LAN ứng dụng" />
          <div className="form-grid">
            <Field label="VLAN" name="vlan" type="number" min={1} max={4094} defaultValue={editing.record?.vlan ?? ""} />
            <Field label="Gateway" name="gateway" className="mono" defaultValue={editing.record?.gateway ?? ""} placeholder="10.20.20.1" />
          </div>
        </RecordDialog>
      )}
      {editing?.kind === "link" && (
        <RecordDialog<InternetLink>
          path="internet-links"
          title={editing.record ? "Sửa đường internet" : "Thêm đường internet"}
          record={editing.record}
          onClose={() => setEditing(null)}
          toInput={({ name = "", provider = "", public_ips = "", bandwidth = "", note = "" }) => ({ name, provider, public_ips, bandwidth, note })}
        >
          <Field label="Tên" name="name" defaultValue={editing.record?.name} placeholder="vd: Đường chính" required maxLength={100} autoFocus />
          <Field label="Nhà mạng" name="provider" defaultValue={editing.record?.provider} />
          <Field label="IP public" name="public_ips" className="mono" defaultValue={editing.record?.public_ips} placeholder="203.0.113.10" />
          <Field label="Băng thông" name="bandwidth" defaultValue={editing.record?.bandwidth} placeholder="vd: 300 Mbps" />
          <Field label="Ghi chú" name="note" defaultValue={editing.record?.note} hint="Đường nào ra internet qua đây, liên hệ khi mất mạng." />
        </RecordDialog>
      )}
    </Panel>
  );
}

const usedBy = (ip: IpRow) => ip.server ?? ip.asset ?? "Giữ chỗ";

function Addresses({
  prefix,
  network,
  ips,
  editable,
  onEdit,
}: {
  prefix: Saved<Prefix>;
  network: string;
  ips: IpRow[];
  editable: boolean;
  onEdit: () => void;
}) {
  const { can } = useMe();
  const [scope] = useProjectScope();
  const servers = useServers();
  const refresh = useRefresh();
  const [selected, setSelected] = useState("");
  const [reserving, setReserving] = useState(false);
  const size = range(prefix.cidr);
  const byAddress = new Map(ips.map((ip) => [ip.address, ip]));
  const mine = new Set((servers.data ?? []).filter((server) => scope && server.project_id === scope).map((server) => server.id));
  const ip = byAddress.get(selected);
  const drawn = size && size.usable <= MAX_CELLS ? Array.from({ length: size.usable }, (_, index) => format(size.first + index)) : null;

  return (
    <div className="swap flex flex-wrap items-start gap-x-8 gap-y-6">
      <section className="min-w-0 flex-[1_1_560px]">
        <div className="cluster !gap-x-4 pb-3">
          <h2>
            {prefix.note || network} <span className="mono !text-sm !font-normal">{prefix.cidr}</span>
          </h2>
          {prefix.gateway && (
            <span className="text-muted">
              gateway <span className="mono">{prefix.gateway}</span>
            </span>
          )}
          <span className="flex-1" />
          {editable && (
            <Button small onClick={onEdit}>
              Sửa dải
            </Button>
          )}
        </div>
        {drawn ? (
          <>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(36px,1fr))] gap-1">
              {drawn.map((address, index) => {
                const taken = byAddress.get(address);
                const gateway = address === prefix.gateway;
                const tip = `${address}: ${taken ? usedBy(taken) : gateway ? "Gateway" : "còn trống"}`;
                return (
                  <button
                    key={address}
                    type="button"
                    style={order(index)}
                    className={`ip-cell mono ${taken || gateway ? "is-used" : ""} ${taken?.server_id && mine.has(taken.server_id) ? "is-mine" : ""} ${
                      address === selected ? "is-selected" : ""
                    }`}
                    title={tip}
                    aria-label={tip}
                    onClick={() => setSelected(address)}
                  >
                    {(parse(address) ?? 0) % 256}
                  </button>
                );
              })}
            </div>
            <p className="pt-2.5 text-muted">
              {scope && "Tím: của dự án đang chọn. "}Xám: đang dùng. Trắng: còn trống.
            </p>
          </>
        ) : (
          <IpTable ips={ips} />
        )}
      </section>
      {drawn && (
        <aside className="flex flex-[0_1_250px] flex-col gap-3" aria-live="polite">
          {!selected && <p className="text-muted">Bấm vào một ô để xem ai đang dùng, hoặc dùng IP đó cho server mới.</p>}
          {selected && (
            <div key={selected} className="swap flex flex-col gap-3">
              <div className="cluster justify-between">
                <span className="mono !text-lg">{selected}</span>
                <CopyButton small value={selected} />
              </div>
              {ip ? (
                <>
                  <Status tone="off">{ip.used_by === "reserved" ? "Đang giữ chỗ" : "Đang dùng"}</Status>
                  <div>
                    {ip.server && <Row label="Server">{ip.server}</Row>}
                    {ip.project && <Row label="Dự án">{ip.project}</Row>}
                    {ip.asset && <Row label="Thiết bị">{ip.asset}</Row>}
                    {ip.note && <Row label="Ghi chú">{ip.note}</Row>}
                  </div>
                  {ip.server_id && (
                    <Link className="btn" to={`/servers/${ip.server_id}`}>
                      Mở chi tiết
                    </Link>
                  )}
                  {ip.asset_id && can("assets.view") && (
                    <Link className="btn" to={`/assets/${ip.asset_id}`}>
                      Mở thiết bị
                    </Link>
                  )}
                  {ip.used_by === "reserved" && editable && (
                    <ActionButton
                      action={async () => {
                        await api("DELETE", `/ips/${ip.id}`);
                        await refresh();
                        toast(`${ip.address} đã trống lại`);
                      }}
                    >
                      Bỏ giữ chỗ
                    </ActionButton>
                  )}
                </>
              ) : selected === prefix.gateway ? (
                <Status tone="off">Gateway của dải</Status>
              ) : (
                <>
                  <Status tone="ok">Còn trống</Status>
                  {can("servers.edit") && (
                    <Link className="btn btn--primary" to={`/servers/new?ip=${selected}&network=${prefix.network_id}`}>
                      Thêm server với IP này
                    </Link>
                  )}
                  {editable && <Button onClick={() => setReserving(true)}>Giữ chỗ</Button>}
                </>
              )}
            </div>
          )}
        </aside>
      )}
      {reserving && (
        <Dialog title={`Giữ chỗ ${selected}`} onClose={() => setReserving(false)}>
          <Form
            submit="Giữ chỗ"
            actions={<Button onClick={() => setReserving(false)}>Hủy</Button>}
            onSubmit={async ({ note = "" }) => {
              await api("POST", "/ips", { network_id: prefix.network_id, address: selected, note });
              await refresh();
              toast(`Đã giữ ${selected}`);
              setReserving(false);
            }}
          >
            <Field label="Để làm gì" name="note" placeholder="vd: Máy in tầng 2" required autoFocus />
          </Form>
        </Dialog>
      )}
    </div>
  );
}

function IpTable({ ips }: { ips: IpRow[] }) {
  if (!ips.length) return <p className="text-muted">Chưa có IP nào đang dùng.</p>;
  return (
    <div className="max-h-96 overflow-auto">
      <table className="table">
        <thead>
          <tr>
            <th className="w-[24%]">IP</th>
            <th>Dùng cho</th>
            <th>Dự án</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          {ips.map((ip) => (
            <tr key={ip.id}>
              <th className="mono">{ip.address}</th>
              <td>
                {ip.server_id ? (
                  <Link className="link" to={`/servers/${ip.server_id}`}>
                    {ip.server}
                  </Link>
                ) : (
                  usedBy(ip)
                )}
              </td>
              <td>{ip.project}</td>
              <td>{ip.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
