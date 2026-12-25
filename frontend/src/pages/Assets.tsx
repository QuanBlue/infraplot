import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, exportReport } from "../api/client";
import { useAssets, useCatalog, useContacts, useNetworks, useRefresh } from "../api/queries";
import type { AssetDetail, AssetInput, AssetRow, AssetStatus, AssignedIp, FileFormat, HandOver, InventorySummary, NewInventory, Return, SavedAsset } from "../api/types";
import { Attachments } from "../components/Attachments";
import { Picker } from "../components/Picker";
import { toast } from "../components/toast";
import { Button, Dialog, Empty, Field, Form, Loaded, Loading, Panel, QuickPanel, Row, SelectField, Status, Tabs, TextField, order } from "../components/ui";
import { date, matches, number } from "../lib/format";
import { ASSET_STATUS } from "../lib/labels";
import { useMe } from "../me";
import { Select } from "./Servers";

const PAGE = 50;
const today = () => new Date().toLocaleDateString("sv");
const expired = (asset: AssetRow) => !!asset.warranty_until && asset.warranty_until < today();
const unique = (values: (string | null)[]) => [...new Set(values.filter((value): value is string => !!value))].sort((a, b) => a.localeCompare(b, "vi"));
const same = (values: string[]) => values.map((value) => [value, value] as const);

const EXPORT_FIELDS: [string, string][] = [
  ["tag", "Mã tài sản"],
  ["type", "Loại"],
  ["model", "Model"],
  ["serial", "Serial"],
  ["status", "Trạng thái"],
  ["holder", "Người giữ"],
  ["department", "Phòng ban"],
  ["location", "Vị trí"],
  ["warranty_until", "Bảo hành đến"],
];

export function AssetStatusLabel({ status }: { status: AssetStatus }) {
  const [name, tone] = ASSET_STATUS[status];
  return <Status tone={tone}>{name}</Status>;
}

export function Assets() {
  const { can } = useMe();
  const { id } = useParams();
  const navigate = useNavigate();
  const assets = useAssets();
  const [tab, setTab] = useState<"assets" | "inventories">("assets");
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [department, setDepartment] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const [adding, setAdding] = useState(false);
  const editable = can("assets.edit");
  const all = assets.data ?? [];
  const found = all.filter(
    (asset) =>
      (!type || asset.type === type) &&
      (!department || asset.department === department) &&
      (!status || asset.status === status) &&
      matches(query, asset.tag, asset.model, asset.serial, asset.holder, asset.location),
  );
  const last = Math.max(0, Math.ceil(found.length / PAGE) - 1);
  const at = Math.min(page, last);
  const filtering = !!(query || type || department || status);
  const change = (set: (value: string) => void) => (value: string) => {
    set(value);
    setPage(0);
  };
  const clear = () => {
    setQuery("");
    setType("");
    setDepartment("");
    setStatus("");
  };
  const save = (format: FileFormat) =>
    exportReport(
      {
        format,
        ids: found.map((asset) => asset.id),
        definition: { dataset: "assets", columns: EXPORT_FIELDS.map(([field, title]) => ({ field, title })), filters: [], split_by: null },
      },
      "Danh sách thiết bị",
    ).then(
      () => toast(`Đã xuất ${found.length} thiết bị`),
      (error: Error) => toast(error.message),
    );

  if (!can("assets.view")) {
    return (
      <Panel>
        <Empty title="Bạn chưa có quyền xem mục này">
          <Link className="btn" to="/my-assets">
            Xem thiết bị của tôi
          </Link>
        </Empty>
      </Panel>
    );
  }
  return (
    <>
      <Panel>
        <div className="cluster">
          <h1 className="flex-1">PC và thiết bị</h1>
          {editable && (
            <>
              <Link className="btn" to="/import/assets">
                Nhập CSV
              </Link>
              <Button variant="primary" onClick={() => setAdding(true)}>
                Thêm thiết bị
              </Button>
            </>
          )}
        </div>
        <Tabs label="Thiết bị" value={tab} onChange={setTab} items={[["assets", "Thiết bị"], ["inventories", "Kiểm kê"]]} />
        {tab === "inventories" ? (
          <Inventories editable={editable} />
        ) : (
          <>
            <div className="cluster">
              <input
                className="input !w-[240px]"
                type="search"
                aria-label="Tìm thiết bị"
                placeholder="Mã, model, serial, người giữ"
                value={query}
                onChange={(event) => change(setQuery)(event.target.value)}
              />
              <Select label="Mọi loại" value={type} onChange={change(setType)} options={same(unique(all.map((asset) => asset.type)))} />
              <Select label="Mọi phòng ban" value={department} onChange={change(setDepartment)} options={same(unique(all.map((asset) => asset.department)))} />
              <Select
                label="Mọi trạng thái"
                value={status}
                onChange={change(setStatus)}
                options={Object.entries(ASSET_STATUS).map(([key, [name]]) => [key, name] as const)}
              />
              {filtering && (
                <button type="button" className="link" onClick={clear}>
                  Xóa bộ lọc
                </button>
              )}
              <span className="flex-1" />
              {found.length > 0 && (
                <>
                  <Link className="btn" to="/assets/labels" state={{ ids: found.map((asset) => asset.id) }}>
                    In nhãn QR
                  </Link>
                  <Button onClick={() => save("xlsx")}>Xuất Excel</Button>
                  <Button onClick={() => save("csv")}>CSV</Button>
                </>
              )}
            </div>
            <Loaded query={assets}>
              {() =>
                found.length ? (
                  <>
                    <div className="overflow-x-auto">
                      <table className={`table min-w-[720px] ${id ? "is-compact" : ""}`}>
                        <thead>
                          <tr>
                            <th className="w-[13%]">Mã</th>
                            <th className="w-[12%]">Loại</th>
                            <th>Model</th>
                            <th className="w-[23%]">Người giữ</th>
                            <th className="w-[13%]">Trạng thái</th>
                            <th className="w-[15%]">Bảo hành</th>
                          </tr>
                        </thead>
                        <tbody>
                          {found.slice(at * PAGE, (at + 1) * PAGE).map((asset, index) => (
                            <tr
                              key={asset.id}
                              data-href=""
                              style={order(index)}
                              className={asset.id === id ? "is-selected" : ""}
                              onClick={() => navigate(asset.id === id ? "/assets" : `/assets/${asset.id}`)}
                            >
                              <th>
                                <button type="button" className="mono cursor-pointer !font-medium">
                                  {asset.tag}
                                </button>
                              </th>
                              <td>{asset.type}</td>
                              <td title={asset.model}>{asset.model}</td>
                              <td title={asset.holder ?? ""}>{asset.holder ?? <span className="text-muted">Chưa giao</span>}</td>
                              <td>
                                <AssetStatusLabel status={asset.status} />
                              </td>
                              <td>
                                {!asset.warranty_until ? (
                                  <span className="text-muted">Chưa có</span>
                                ) : expired(asset) ? (
                                  <span className="missing">Hết hạn {date(asset.warranty_until)}</span>
                                ) : (
                                  `Đến ${date(asset.warranty_until)}`
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="cluster">
                      <span className="flex-1 text-muted">
                        {at * PAGE + 1} đến {Math.min((at + 1) * PAGE, found.length)} trong {number(found.length)}
                      </span>
                      {last > 0 && (
                        <>
                          <Button disabled={at === 0} onClick={() => setPage(at - 1)}>
                            Trước
                          </Button>
                          <Button disabled={at === last} onClick={() => setPage(at + 1)}>
                            Sau
                          </Button>
                        </>
                      )}
                    </div>
                  </>
                ) : filtering ? (
                  <Empty title="Không có thiết bị nào khớp">
                    <Button onClick={clear}>Xóa bộ lọc</Button>
                  </Empty>
                ) : (
                  <Empty title="Chưa có thiết bị nào">
                    {editable && (
                      <span>
                        Tạo loại thiết bị trong{" "}
                        <Link className="link" to="/lists">
                          Danh mục
                        </Link>
                        , rồi thêm từng máy hoặc nhập cả danh sách từ CSV.
                      </span>
                    )}
                  </Empty>
                )
              }
            </Loaded>
          </>
        )}
      </Panel>
      {id && <AssetPanel key={id} id={id} editable={editable} onClose={() => navigate("/assets")} />}
      {adding && <AssetDialog onClose={() => setAdding(false)} onSaved={(saved) => navigate(`/assets/${saved}`)} />}
    </>
  );
}

function AssetPanel({ id, editable, onClose }: { id: string; editable: boolean; onClose: () => void }) {
  const { can } = useMe();
  const refresh = useRefresh();
  const detail = useQuery({ queryKey: ["assets", id], queryFn: () => api<AssetDetail>("GET", `/assets/${id}`) });
  const networks = useNetworks();
  const [dialog, setDialog] = useState<"edit" | "hand" | "return" | "ips" | null>(null);
  if (!detail.data) {
    return (
      <QuickPanel label="Thiết bị" title="Thiết bị" onClose={onClose}>
        {detail.isPending ? <Loading rows={6} /> : <Loaded query={detail}>{() => null}</Loaded>}
      </QuickPanel>
    );
  }
  const { asset, ips, assignments } = detail.data;
  const close = () => setDialog(null);
  const done = async (text: string) => {
    await refresh();
    toast(text);
    close();
  };
  return (
    <QuickPanel label={`Thiết bị ${asset.tag}`} title={asset.tag} status={<AssetStatusLabel status={asset.status} />} onClose={onClose}>
      {editable && (
        <div className="cluster">
          <Button variant="primary" onClick={() => setDialog("hand")}>
            {asset.holder ? "Chuyển người" : "Bàn giao"}
          </Button>
          {asset.holder && <Button onClick={() => setDialog("return")}>Nhận lại</Button>}
          <Button onClick={() => setDialog("edit")}>Sửa</Button>
        </div>
      )}
      <div>
        <Row label="Loại">{asset.type}</Row>
        <Row label="Model">{asset.model}</Row>
        <Row label="Serial" mono>
          {asset.serial}
        </Row>
        <Row label="Người giữ">{asset.holder}</Row>
        <Row label="Phòng ban">{asset.department}</Row>
        <Row label="Vị trí">{asset.location}</Row>
        <Row label="Ngày mua">{date(asset.purchased_on)}</Row>
        <Row label="Giá">{asset.price !== null && `${number(asset.price)} đ`}</Row>
        <Row label="Nhà cung cấp">{asset.supplier}</Row>
        <Row label="Bảo hành">
          {asset.warranty_until && (
            <span className={expired(asset) ? "missing" : ""}>
              {expired(asset) ? "Hết hạn" : "Đến"} {date(asset.warranty_until)}
            </span>
          )}
        </Row>
        {asset.note && <Row label="Ghi chú">{asset.note}</Row>}
      </div>
      <div>
        <div className="cluster">
          <h3 className="flex-1">IP</h3>
          {can("networks.edit") && (
            <Button small onClick={() => setDialog("ips")}>
              Sửa IP
            </Button>
          )}
        </div>
        {ips.map((ip) => (
          <div key={`${ip.network_id}${ip.address}`} className="field-row">
            <span>{networks.data?.find((network) => network.id === ip.network_id)?.name}</span>
            <span className="mono">{ip.address}</span>
          </div>
        ))}
        {!ips.length && <p className="py-1 text-muted">Không có IP cố định.</p>}
      </div>
      <div>
        <h3 className="pb-1">Người đã giữ</h3>
        {assignments.map((item) => (
          <div key={item.id} className="border-b border-border py-1.5">
            <b>{item.contact}</b>
            <span className="block text-muted">
              {date(item.assigned_at)} {item.returned_at ? `đến ${date(item.returned_at)}` : item.confirmed_at ? "đến nay, đã xác nhận" : "đến nay, chờ xác nhận"}
            </span>
            {(item.return_note || item.note) && <span className="block">{item.return_note || item.note}</span>}
          </div>
        ))}
        {!assignments.length && <p className="py-1 text-muted">Chưa bàn giao cho ai.</p>}
      </div>
      <Attachments parent={`asset_id=${asset.id}`} editable={editable} />
      <Link className="btn" to="/assets/labels" state={{ ids: [asset.id] }}>
        In nhãn QR
      </Link>

      {dialog === "edit" && <AssetDialog asset={asset} onClose={close} />}
      {dialog === "hand" && <HandOverDialog asset={asset} onClose={close} onDone={done} />}
      {dialog === "return" && (
        <Dialog title={`Nhận lại ${asset.tag}`} onClose={close}>
          <Form
            submit="Nhận lại"
            actions={<Button onClick={close}>Hủy</Button>}
            onSubmit={async ({ status, note = "" }) => {
              const body: Return = { status: status as AssetStatus, note, version: asset.version };
              await api("POST", `/assets/${asset.id}/return`, body);
              await done(`Đã nhận lại ${asset.tag}`);
            }}
          >
            <p>
              Nhận từ <b>{asset.holder}</b>.
            </p>
            <SelectField label="Chuyển tới" name="status">
              <option value="in_stock">Trong kho</option>
              <option value="repair">Đang sửa</option>
              <option value="lost">Thất lạc</option>
              <option value="retired">Ngừng dùng</option>
            </SelectField>
            <TextField label="Tình trạng" name="note" rows={3} placeholder="vd: Đủ sạc, trầy nhẹ ở nắp" />
          </Form>
        </Dialog>
      )}
      {dialog === "ips" && <IpsDialog asset={asset} ips={ips} onClose={close} onDone={done} />}
    </QuickPanel>
  );
}

function HandOverDialog({ asset, onClose, onDone }: { asset: AssetRow; onClose: () => void; onDone: (text: string) => Promise<void> }) {
  const contacts = useContacts();
  const [contact, setContact] = useState("");
  const name = contacts.data?.find((item) => item.id === contact)?.name;
  return (
    <Dialog title={`Bàn giao ${asset.tag}`} onClose={onClose}>
      <Form
        submit="Bàn giao"
        actions={<Button onClick={onClose}>Hủy</Button>}
        onSubmit={async ({ note = "" }) => {
          const body: HandOver = { contact_id: contact, note, version: asset.version };
          await api("POST", `/assets/${asset.id}/hand-over`, body);
          await onDone(`Đã bàn giao ${asset.tag} cho ${name}`);
        }}
      >
        <Picker
          label="Người nhận"
          name="contact_id"
          required
          value={contact}
          onChange={setContact}
          options={(contacts.data ?? []).filter((item) => item.active).map((item) => ({ id: item.id, name: item.name, detail: item.department || item.email }))}
          hint="Nếu người này có tài khoản, họ tự xác nhận đã nhận ở mục Thiết bị của tôi."
        />
        <TextField label="Ghi chú" name="note" rows={3} placeholder="vd: Kèm sạc và túi" />
      </Form>
    </Dialog>
  );
}

function IpsDialog({ asset, ips, onClose, onDone }: { asset: AssetRow; ips: AssignedIp[]; onClose: () => void; onDone: (text: string) => Promise<void> }) {
  const networks = useNetworks();
  const [rows, setRows] = useState(ips.length ? ips : [{ network_id: "", address: "", is_primary: false, note: "" }]);
  const edit = (at: number, change: Partial<AssignedIp>) => setRows(rows.map((row, index) => (index === at ? { ...row, ...change } : row)));
  const first = networks.data?.[0]?.id ?? "";
  return (
    <Dialog title={`IP của ${asset.tag}`} onClose={onClose}>
      <Form
        submit="Lưu"
        actions={<Button onClick={onClose}>Hủy</Button>}
        onSubmit={async () => {
          const body = rows.filter((row) => row.address.trim()).map((row) => ({ ...row, network_id: row.network_id || first, address: row.address.trim() }));
          await api("PUT", `/assets/${asset.id}/ips`, body);
          await onDone("Đã lưu IP");
        }}
      >
        {rows.map((row, index) => (
          <div key={index} className="cluster !flex-nowrap">
            <select className="input" aria-label={`Vùng mạng ${index + 1}`} value={row.network_id || first} onChange={(event) => edit(index, { network_id: event.target.value })}>
              {networks.data?.map((network) => (
                <option key={network.id} value={network.id}>
                  {network.name}
                </option>
              ))}
            </select>
            <input className="input mono" aria-label={`IP ${index + 1}`} placeholder="10.0.0.20" value={row.address} onChange={(event) => edit(index, { address: event.target.value })} />
            <Button onClick={() => setRows(rows.filter((_, at) => at !== index))}>Bỏ</Button>
          </div>
        ))}
        <Button className="self-start" onClick={() => setRows([...rows, { network_id: first, address: "", is_primary: false, note: "" }])}>
          Thêm IP
        </Button>
      </Form>
    </Dialog>
  );
}

function AssetDialog({ asset, onClose, onSaved }: { asset?: AssetRow; onClose: () => void; onSaved?: (id: string) => void }) {
  const refresh = useRefresh();
  const types = useCatalog("asset_type");
  const locations = useCatalog("location");
  return (
    <Dialog title={asset ? `Sửa ${asset.tag}` : "Thêm thiết bị"} wide onClose={onClose}>
      <Form
        submit="Lưu"
        actions={<Button onClick={onClose}>Hủy</Button>}
        onSubmit={async (values) => {
          const text = (name: string) => values[name]?.trim() ?? "";
          const body: AssetInput = {
            tag: text("tag"),
            type_id: text("type_id"),
            model: text("model"),
            serial: text("serial"),
            status: (text("status") || asset?.status || "in_stock") as AssetStatus,
            location_id: text("location_id") || null,
            purchased_on: text("purchased_on") || null,
            price: text("price") ? Number(text("price")) : null,
            supplier: text("supplier"),
            warranty_until: text("warranty_until") || null,
            note: text("note"),
          };
          const saved = asset
            ? await api("PATCH", `/assets/${asset.id}`, { ...body, version: asset.version })
            : await api<SavedAsset>("POST", "/assets", body);
          await refresh();
          toast(`Đã lưu ${body.tag}`);
          onClose();
          if (!asset) onSaved?.((saved as SavedAsset).id);
        }}
      >
        <div className="form-grid">
          <Field label="Mã tài sản" name="tag" className="mono" defaultValue={asset?.tag} placeholder="PC-0001" required autoFocus />
          <SelectField label="Loại" name="type_id" defaultValue={asset?.type_id} required>
            {types.data
              ?.filter((item) => item.active || item.id === asset?.type_id)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </SelectField>
          <Field label="Model" name="model" defaultValue={asset?.model} />
          <Field label="Serial" name="serial" className="mono" defaultValue={asset?.serial} />
          {!asset?.holder && (
            <SelectField label="Trạng thái" name="status" defaultValue={asset?.status} hint='Dùng nút "Bàn giao" để chuyển sang đang dùng.'>
              {(["in_stock", "repair", "lost", "retired"] as const).map((key) => (
                <option key={key} value={key}>
                  {ASSET_STATUS[key][0]}
                </option>
              ))}
            </SelectField>
          )}
          <SelectField label="Vị trí" name="location_id" defaultValue={asset?.location_id ?? ""}>
            <option value="">Chưa rõ</option>
            {locations.data
              ?.filter((item) => item.active || item.id === asset?.location_id)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </SelectField>
          <Field label="Ngày mua" name="purchased_on" type="date" defaultValue={asset?.purchased_on ?? ""} />
          <Field label="Hết bảo hành" name="warranty_until" type="date" defaultValue={asset?.warranty_until ?? ""} />
          <Field label="Giá (đ)" name="price" type="number" min={0} step={1} defaultValue={asset?.price ?? ""} />
          <Field label="Nhà cung cấp" name="supplier" defaultValue={asset?.supplier} />
        </div>
        <TextField label="Ghi chú" name="note" rows={3} defaultValue={asset?.note} />
      </Form>
    </Dialog>
  );
}

function Inventories({ editable }: { editable: boolean }) {
  const navigate = useNavigate();
  const refresh = useRefresh();
  const locations = useCatalog("location");
  const inventories = useQuery({ queryKey: ["inventories"], queryFn: () => api<InventorySummary[]>("GET", "/inventories") });
  const [adding, setAdding] = useState(false);
  return (
    <div className="swap flex flex-col gap-3.5">
      <div className="cluster">
        <p className="flex-1 text-muted">Mỗi đợt chụp lại danh sách thiết bị, rồi đánh dấu từng máy: có, thiếu hoặc sai thông tin.</p>
        {editable && (
          <Button variant="primary" onClick={() => setAdding(true)}>
            Bắt đầu kiểm kê
          </Button>
        )}
      </div>
      <Loaded query={inventories}>
        {(data) =>
          data.length ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Đợt kiểm kê</th>
                  <th className="w-[15%]">Bắt đầu</th>
                  <th className="w-[26%]">Đã kiểm</th>
                  <th className="w-[12%]">Có vấn đề</th>
                  <th className="w-[14%]">Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {data.map((item, index) => (
                  <tr key={item.id} data-href="" style={order(index)} onClick={() => navigate(`/assets/inventories/${item.id}`)}>
                    <th>
                      <Link to={`/assets/inventories/${item.id}`}>{item.name}</Link>
                    </th>
                    <td>{date(item.created_at)}</td>
                    <td>
                      <span className="flex items-center gap-2.5">
                        <span className="meter flex-1">
                          <i style={{ width: `${(item.checked / Math.max(1, item.total)) * 100}%` }} />
                        </span>
                        <span className="w-16 tabular-nums">
                          {item.checked} / {item.total}
                        </span>
                      </span>
                    </td>
                    <td>{item.problems > 0 ? <Status tone="warn">{item.problems}</Status> : "0"}</td>
                    <td>
                      <Status tone={item.closed_at ? "off" : "ok"}>{item.closed_at ? "Đã chốt" : "Đang kiểm"}</Status>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty title="Chưa có đợt kiểm kê nào" />
          )
        }
      </Loaded>
      {adding && (
        <Dialog title="Bắt đầu kiểm kê" onClose={() => setAdding(false)}>
          <Form
            submit="Bắt đầu"
            actions={<Button onClick={() => setAdding(false)}>Hủy</Button>}
            onSubmit={async ({ name = "", location_id }) => {
              const body: NewInventory = { name, location_id: location_id || null };
              const { id } = await api<SavedAsset>("POST", "/inventories", body);
              await refresh();
              await navigate(`/assets/inventories/${id}`);
            }}
          >
            <Field label="Tên đợt" name="name" defaultValue={`Kiểm kê ${date(today())}`} required autoFocus />
            <SelectField label="Phạm vi" name="location_id">
              <option value="">Tất cả thiết bị</option>
              {locations.data?.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </SelectField>
          </Form>
        </Dialog>
      )}
    </div>
  );
}
