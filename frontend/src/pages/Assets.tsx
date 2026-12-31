import { contactAccount, personDetail, personLabel } from "../lib/people";
import { useTableOptions } from "../components/TableOptions";
import { useTableQuery, useTableTab } from "../lib/tableQuery";
import { ProfileHover } from "../components/ProfileCard";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, exportReport } from "../api/client";
import { useAssets, useCatalog, useContacts, useNetworks, useRefresh } from "../api/queries";
import type { AssetDetail, AssetInput, AssetRow, AssetStatus, AssignedIp, FileFormat, HandOver, InventorySummary, NewInventory, Return, SavedAsset } from "../api/types";
import { Attachments } from "../components/Attachments";
import { Icon } from "../components/Icon";
import { Picker } from "../components/Picker";
import { SearchInput } from "../components/SearchInput";
import { toast } from "../components/toast";
import { Button, Dialog, Dropdown, Empty, ExportMenu, Field, Form, Loaded, Pagination, Panel, QuickPanel, Row, SelectField, SortTh, Status, Tabs, TextField, usePagination, useSort } from "../components/ui";
import { date, formatDigits, formatMoney, matches } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { assetStatuses } from "../lib/labels";
import { useMe } from "../me";
import { Select } from "./Servers";

const today = () => new Date().toLocaleDateString("sv");
const expired = (asset: AssetRow) => !!asset.warranty_until && asset.warranty_until < today();
const unique = (values: (string | null)[]) => [...new Set(values.filter((value): value is string => !!value))].sort((a, b) => a.localeCompare(b, "vi"));
const same = (values: string[]) => values.map((value) => [value, value] as const);

export function AssetStatusLabel({ status }: { status: AssetStatus }) {
  const { lang } = useI18n();
  const [name, tone] = assetStatuses(lang)[status];
  return <Status tone={tone}>{name}</Status>;
}

export function Assets() {
  const { lang, t } = useI18n();
  const statuses = assetStatuses(lang);
  const { can } = useMe();
  const { id } = useParams();
  const navigate = useNavigate();
  const assets = useAssets();
  const [tab, setTab] = useTableTab("assets.tab", ["assets", "inventories"]);
  const state = useTableQuery("assets.", {
    q: null, type: assets.data?.map(a => a.type) ?? null,
    department: assets.data?.map(a => a.department ?? "") ?? null, status: Object.keys(statuses),
  }, ["tag", "type", "model", "holder", "status", "warranty"]);
  const { q: query, type, department, status } = state.values;
  const options = useTableOptions("assets", {
    type: t("Loại", "Type"), model: "Model", holder: t("Người giữ", "Holder"),
    status: t("Trạng thái", "Status"), warranty: t("Bảo hành", "Warranty"),
  }, state);
  const selectAsset = (id?: string) => navigate({ pathname: id ? `/assets/${id}` : "/assets", search: state.search });
  const [adding, setAdding] = useState(false);
  const editable = can("assets.edit");
  const all = assets.data ?? [];
  const found = all.filter(
    (asset) =>
      (!type || asset.type === type) &&
      (!department || asset.department === department) &&
      (!status || asset.status === status) &&
      matches(query, asset.tag, asset.model, asset.serial, asset.holder, asset.holder_account, asset.location),
  );
  const { sorted, sort, toggle: toggleSort } = useSort(
    found,
    (asset, key: "tag" | "type" | "model" | "holder" | "status" | "warranty") => {
      switch (key) {
        case "tag":
          return asset.tag;
        case "type":
          return asset.type;
        case "model":
          return asset.model;
        case "holder":
          return personLabel(asset.holder_account, asset.holder);
        case "status":
          return statuses[asset.status][0];
        case "warranty":
          return asset.warranty_until;
      }
    },
    null,
    state.control,
  );
  const paged = usePagination(sorted, 25, state.pagination);
  const filtering = !!(query || type || department || status);
  const clear = () => state.update({ q: "", type: "", department: "", status: "" });
  const exportFields: [string, string][] = [
    ["tag", t("Mã tài sản", "Asset tag")],
    ["type", t("Loại", "Type")],
    ["model", "Model"],
    ["serial", "Serial"],
    ["status", t("Trạng thái", "Status")],
    ["holder", t("Người giữ", "Holder")],
    ["department", t("Phòng ban", "Department")],
    ["location", t("Vị trí", "Location")],
    ["warranty_until", t("Bảo hành đến", "Warranty until")],
  ];
  const save = (format: FileFormat) =>
    exportReport(
      {
        format,
        ids: found.map((asset) => asset.id),
        definition: { dataset: "assets", columns: exportFields.map(([field, title]) => ({ field, title })), filters: [], split_by: null },
      },
      t("Danh sách thiết bị", "Asset list"),
    ).then(
      () => toast(t(`Đã xuất ${found.length} thiết bị`, `Exported ${found.length} devices`)),
      (error: Error) => toast(error.message),
    );

  if (!can("assets.view")) {
    return (
      <Panel>
        <Empty title={t("Bạn chưa có quyền xem mục này", "You don't have permission to view this section")}>
          <Link className="btn" to="/my-assets">
            {t("Xem thiết bị của tôi", "View my devices")}
          </Link>
        </Empty>
      </Panel>
    );
  }
  return (
    <>
      <Panel className="panel--fill">
        <div className="cluster">
          <h1 className="flex-1">{t("PC và thiết bị", "PCs & devices")}</h1>
          {editable && (
            <Link className="btn" to="/import/assets">
              <Icon name="upload" size={14} />
              Import
            </Link>
          )}
          {tab === "assets" && options.menu}
          <ExportMenu disabled={!found.length} onExport={(fmt) => save(fmt)} />
          {editable && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Icon name="plus" size={14} />
              {t("Thêm thiết bị", "Add device")}
            </Button>
          )}
        </div>
        <Tabs
          label={t("Thiết bị", "Devices")}
          value={tab}
          onChange={setTab}
          items={[
            ["assets", t("Thiết bị", "Devices")],
            ["inventories", t("Kiểm kê", "Inventories")],
          ]}
        />
        {tab === "inventories" ? (
          <Inventories editable={editable} />
        ) : (
          <>
            <div className="cluster">
              <SearchInput
                className="!w-[240px]"
                aria-label={t("Tìm thiết bị", "Search devices")}
                placeholder={t("Mã, model, serial, người giữ", "Tag, model, serial, holder")}
                value={query}
                onSearch={(q) => state.update({ q })}
              />
              <Select label={t("Mọi loại", "All types")} value={type} onChange={type => state.update({ type })} options={same(unique(all.map((asset) => asset.type)))} />
              <Select label={t("Mọi phòng ban", "All departments")} value={department} onChange={department => state.update({ department })} options={same(unique(all.map((asset) => asset.department)))} />
              <Select
                label={t("Mọi trạng thái", "All statuses")}
                value={status}
                onChange={status => state.update({ status })}
                options={Object.entries(statuses).map(([key, [name]]) => [key, name] as const)}
              />
              {filtering && (
                <button type="button" className="link" onClick={clear}>
                  {t("Xóa bộ lọc", "Clear filters")}
                </button>
              )}
              <span className="flex-1" />
              {found.length > 0 && (
                <Link className="btn" to="/assets/labels" state={{ ids: found.map((asset) => asset.id) }}>
                  {t("In nhãn QR", "Print QR labels")}
                </Link>
              )}
            </div>
            <Loaded query={assets} skeleton="table">
              {() =>
                found.length ? (
                  <>
                    <div className="table-scroll">
                      <table style={options.style} className={`table min-w-[720px] ${options.className} ${id ? "is-compact" : ""}`}>
                        <thead>
                          <tr>
                            <SortTh col="tag" sort={sort} onSort={toggleSort} className="w-[13%]">{t("Mã", "Tag")}</SortTh>
                            {options.show("type") && <SortTh col="type" sort={sort} onSort={toggleSort} className="w-[12%]">{t("Loại", "Type")}</SortTh>}
                            {options.show("model") && <SortTh col="model" sort={sort} onSort={toggleSort} className="col-flex">Model</SortTh>}
                            {options.show("holder") && <SortTh col="holder" sort={sort} onSort={toggleSort} className="w-[23%]">{t("Người giữ", "Holder")}</SortTh>}
                            {options.show("status") && <SortTh col="status" sort={sort} onSort={toggleSort} className="w-[13%]">{t("Trạng thái", "Status")}</SortTh>}
                            {options.show("warranty") && <SortTh col="warranty" sort={sort} onSort={toggleSort} className="w-[15%]">{t("Bảo hành", "Warranty")}</SortTh>}
                          </tr>
                        </thead>
                        <tbody>
                          {paged.items.map((asset) => (
                            <tr
                              key={asset.id}
                              data-href=""
                              className={asset.id === id ? "is-selected" : ""}
                              onClick={() => selectAsset(asset.id === id ? undefined : asset.id)}
                            >
                              <th>
                                <button type="button" className="mono cursor-pointer !font-medium">
                                  {asset.tag}
                                </button>
                              </th>
                              {options.show("type") && <td>{asset.type}</td>}
                              {options.show("model") && <td title={asset.model}>{asset.model}</td>}
                              {options.show("holder") && <td>{asset.holder ? <ProfileHover contactId={asset.holder_id} name={asset.holder} account={asset.holder_account} /> : <span className="text-muted">{t("Chưa giao", "Unassigned")}</span>}</td>}
                              {options.show("status") && <td>
                                <AssetStatusLabel status={asset.status} />
                              </td>}
                              {options.show("warranty") && <td>
                                {!asset.warranty_until ? (
                                  <span className="text-muted">{t("Chưa có", "None")}</span>
                                ) : expired(asset) ? (
                                  <span className="missing">{t(`Hết hạn ${date(asset.warranty_until)}`, `Expired ${date(asset.warranty_until)}`)}</span>
                                ) : (
                                  t(`Đến ${date(asset.warranty_until)}`, `Until ${date(asset.warranty_until)}`)
                                )}
                              </td>}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <Pagination
                      page={paged.page}
                      pages={paged.pages}
                      pageSize={paged.pageSize}
                      total={paged.total}
                      start={paged.start}
                      end={paged.end}
                      onPage={paged.setPage}
                      onPageSize={paged.setPageSize}
                      unit={t("thiết bị", "devices")}
                    />
                  </>
                ) : filtering ? (
                  <Empty title={t("Không có thiết bị nào khớp", "No matching devices")}>
                    <Button onClick={clear}>{t("Xóa bộ lọc", "Clear filters")}</Button>
                  </Empty>
                ) : (
                  <Empty title={t("Chưa có thiết bị nào", "No devices yet")}>
                    {editable && (
                      <span>
                        {t(
                          <>
                            Tạo loại thiết bị trong{" "}
                            <Link className="link" to="/lists">
                              Danh mục
                            </Link>
                            , rồi thêm từng máy hoặc nhập cả danh sách từ CSV.
                          </>,
                          <>
                            Create device types in{" "}
                            <Link className="link" to="/lists">
                              Catalog
                            </Link>
                            , then add devices individually or import a list from CSV.
                          </>,
                        )}
                      </span>
                    )}
                  </Empty>
                )
              }
            </Loaded>
          </>
        )}
      </Panel>
      {id && <AssetPanel key={id} id={id} editable={editable} onClose={() => selectAsset()} />}
      {adding && <AssetDialog onClose={() => setAdding(false)} onSaved={(saved) => selectAsset(saved)} />}
    </>
  );
}

function AssetPanel({ id, editable, onClose }: { id: string; editable: boolean; onClose: () => void }) {
  const { lang, t } = useI18n();
  const statuses = assetStatuses(lang);
  const { can } = useMe();
  const refresh = useRefresh();
  const detail = useQuery({ queryKey: ["assets", id], queryFn: () => api<AssetDetail>("GET", `/assets/${id}`) });
  const networks = useNetworks();
  const [dialog, setDialog] = useState<"edit" | "hand" | "return" | "ips" | null>(null);
  if (!detail.data) {
    return (
      <QuickPanel label={t("Thiết bị", "Device")} title={t("Thiết bị", "Device")} onClose={onClose}>
        <Loaded query={detail} skeleton="detail">{() => null}</Loaded>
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
    <QuickPanel label={t(`Thiết bị ${asset.tag}`, `Device ${asset.tag}`)} title={asset.tag} status={<AssetStatusLabel status={asset.status} />} onClose={onClose}>
      {editable && (
        <div className="cluster">
          <Button variant="primary" onClick={() => setDialog("hand")}>
            {asset.holder ? t("Chuyển người", "Reassign") : t("Bàn giao", "Hand over")}
          </Button>
          {asset.holder && <Button onClick={() => setDialog("return")}>{t("Nhận lại", "Return")}</Button>}
          <Button onClick={() => setDialog("edit")}>{t("Sửa", "Edit")}</Button>
        </div>
      )}
      <div>
        <Row label={t("Loại", "Type")}>{asset.type}</Row>
        <Row label="Model">{asset.model}</Row>
        <Row label="Serial" mono>
          {asset.serial}
        </Row>
        <Row label={t("Người giữ", "Holder")}><ProfileHover contactId={asset.holder_id} name={asset.holder} account={asset.holder_account} /></Row>
        <Row label={t("Phòng ban", "Department")}>{asset.department}</Row>
        <Row label={t("Vị trí", "Location")}>{asset.location}</Row>
        <Row label={t("Ngày mua", "Purchase date")}>{date(asset.purchased_on)}</Row>
        <Row label={t("Đơn giá", "Unit price")}>{asset.price !== null && formatMoney(asset.price, asset.currency)}</Row>
        <Row label={t("Nhà cung cấp", "Supplier")}>{asset.supplier}</Row>
        <Row label={t("Bảo hành", "Warranty")}>
          {asset.warranty_until && (
            <span className={expired(asset) ? "missing" : ""}>
              {expired(asset) ? t("Hết hạn", "Expired") : t("Đến", "Until")} {date(asset.warranty_until)}
            </span>
          )}
        </Row>
        {asset.note && <Row label={t("Ghi chú", "Note")}>{asset.note}</Row>}
      </div>
      <div>
        <div className="cluster">
          <h3 className="flex-1">IP</h3>
          {can("networks.edit") && (
            <Button small onClick={() => setDialog("ips")}>
              {t("Sửa IP", "Edit IPs")}
            </Button>
          )}
        </div>
        {ips.map((ip) => (
          <div key={`${ip.network_id}${ip.address}`} className="field-row">
            <span>{networks.data?.find((network) => network.id === ip.network_id)?.name}</span>
            <span className="mono">{ip.address}</span>
          </div>
        ))}
        {!ips.length && <p className="py-1 text-muted">{t("Không có IP cố định.", "No static IPs.")}</p>}
      </div>
      <div>
        <h3 className="pb-1">{t("Người đã giữ", "Assignment history")}</h3>
        {assignments.map((item) => (
          <div key={item.id} className="border-b border-border py-1.5">
            <b><ProfileHover contactId={item.contact_id} name={item.contact} account={item.contact_account} /></b>
            <span className="block text-muted">
              {date(item.assigned_at)}{" "}
              {item.returned_at
                ? t(`đến ${date(item.returned_at)}`, `to ${date(item.returned_at)}`)
                : item.confirmed_at
                  ? t("đến nay, đã xác nhận", "to present, confirmed")
                  : t("đến nay, chờ xác nhận", "to present, awaiting confirmation")}
            </span>
            {(item.return_note || item.note) && <span className="block">{item.return_note || item.note}</span>}
          </div>
        ))}
        {!assignments.length && <p className="py-1 text-muted">{t("Chưa bàn giao cho ai.", "Not handed over to anyone yet.")}</p>}
      </div>
      <Attachments parent={`asset_id=${asset.id}`} editable={editable} />
      <Link className="btn" to="/assets/labels" state={{ ids: [asset.id] }}>
        {t("In nhãn QR", "Print QR label")}
      </Link>

      {dialog === "edit" && <AssetDialog asset={asset} onClose={close} />}
      {dialog === "hand" && <HandOverDialog asset={asset} onClose={close} onDone={done} />}
      {dialog === "return" && (
        <Dialog title={t(`Nhận lại ${asset.tag}`, `Return ${asset.tag}`)} onClose={close}>
          <Form
            submit={t("Nhận lại", "Return")}
            actions={<Button onClick={close}>{t("Hủy", "Cancel")}</Button>}
            onSubmit={async ({ status, note = "" }) => {
              const body: Return = { status: status as AssetStatus, note, version: asset.version };
              await api("POST", `/assets/${asset.id}/return`, body);
              await done(t(`Đã nhận lại ${asset.tag}`, `Returned ${asset.tag}`));
            }}
          >
            <p>
              {t(
                <>
                  Nhận từ <b>{asset.holder}</b>.
                </>,
                <>
                  Returning from <b>{asset.holder}</b>.
                </>,
              )}
            </p>
            <SelectField label={t("Chuyển tới", "Move to")} name="status">
              <option value="in_stock">{statuses.in_stock[0]}</option>
              <option value="repair">{statuses.repair[0]}</option>
              <option value="lost">{statuses.lost[0]}</option>
              <option value="retired">{statuses.retired[0]}</option>
            </SelectField>
            <TextField label={t("Tình trạng", "Condition")} name="note" rows={3} placeholder={t("vd: Đủ sạc, trầy nhẹ ở nắp", "e.g. Charger included, minor scratch on lid")} />
          </Form>
        </Dialog>
      )}
      {dialog === "ips" && <IpsDialog asset={asset} ips={ips} onClose={close} onDone={done} />}
    </QuickPanel>
  );
}

function HandOverDialog({ asset, onClose, onDone }: { asset: AssetRow; onClose: () => void; onDone: (text: string) => Promise<void> }) {
  const t = useT();
  const contacts = useContacts();
  const [contact, setContact] = useState("");
  const name = contacts.data?.find((item) => item.id === contact)?.name;
  return (
    <Dialog title={t(`Bàn giao ${asset.tag}`, `Hand over ${asset.tag}`)} onClose={onClose}>
      <Form
        submit={t("Bàn giao", "Hand over")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async ({ note = "" }) => {
          const body: HandOver = { contact_id: contact, note, version: asset.version };
          await api("POST", `/assets/${asset.id}/hand-over`, body);
          await onDone(t(`Đã bàn giao ${asset.tag} cho ${name}`, `Handed over ${asset.tag} to ${name}`));
        }}
      >
        <Picker
          label={t("Người nhận", "Recipient")}
          name="contact_id"
          required
          value={contact}
          onChange={setContact}
          options={(contacts.data ?? []).filter((item) => item.active).map((item) => ({ id: item.id, name: item.name, detail: personDetail(contactAccount(item), item.department || item.email) }))}
          hint={t("Nếu người này có tài khoản, họ tự xác nhận đã nhận ở mục Thiết bị của tôi.", "If this person has an account, they can confirm receipt under My devices.")}
        />
        <TextField label={t("Ghi chú", "Note")} name="note" rows={3} placeholder={t("vd: Kèm sạc và túi", "e.g. With charger and bag")} />
      </Form>
    </Dialog>
  );
}

function IpsDialog({ asset, ips, onClose, onDone }: { asset: AssetRow; ips: AssignedIp[]; onClose: () => void; onDone: (text: string) => Promise<void> }) {
  const t = useT();
  const networks = useNetworks();
  const [rows, setRows] = useState(ips.length ? ips : [{ network_id: "", address: "", is_primary: false, note: "" }]);
  const edit = (at: number, change: Partial<AssignedIp>) => setRows(rows.map((row, index) => (index === at ? { ...row, ...change } : row)));
  const first = networks.data?.[0]?.id ?? "";
  return (
    <Dialog draft={rows} title={t(`IP của ${asset.tag}`, `IPs for ${asset.tag}`)} onClose={onClose}>
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async () => {
          const body = rows.filter((row) => row.address.trim()).map((row) => ({ ...row, network_id: row.network_id || first, address: row.address.trim() }));
          await api("PUT", `/assets/${asset.id}/ips`, body);
          await onDone(t("Đã lưu IP", "Saved IPs"));
        }}
      >
        {rows.map((row, index) => (
          <div key={index} className="cluster !flex-nowrap">
            <Dropdown
              aria-label={t(`Vùng mạng ${index + 1}`, `Network ${index + 1}`)}
              value={row.network_id || first}
              options={(networks.data ?? []).map((network) => ({ value: network.id, label: network.name }))}
              onChange={(next) => edit(index, { network_id: next })}
            />
            <input className="input mono" aria-label={`IP ${index + 1}`} placeholder="10.0.0.20" value={row.address} onChange={(event) => edit(index, { address: event.target.value })} />
            <Button onClick={() => setRows(rows.filter((_, at) => at !== index))}>{t("Bỏ", "Remove")}</Button>
          </div>
        ))}
        <Button className="self-start" onClick={() => setRows([...rows, { network_id: first, address: "", is_primary: false, note: "" }])}>
          {t("Thêm IP", "Add IP")}
        </Button>
      </Form>
    </Dialog>
  );
}

const CURRENCIES = [
  { value: "VND", label: "VNĐ" },
  { value: "USD", label: "USD" },
  { value: "EUR", label: "EUR" },
  { value: "JPY", label: "JPY" },
  { value: "SGD", label: "SGD" },
];

function AssetDialog({ asset, onClose, onSaved }: { asset?: AssetRow; onClose: () => void; onSaved?: (id: string) => void }) {
  const { lang, t } = useI18n();
  const statuses = assetStatuses(lang);
  const refresh = useRefresh();
  const types = useCatalog("asset_type");
  const locations = useCatalog("location");
  const [priceText, setPriceText] = useState(asset?.price != null ? formatDigits(String(asset.price)) : "");
  const [currency, setCurrency] = useState(asset?.currency || "VND");
  return (
    <Dialog title={asset ? t(`Sửa ${asset.tag}`, `Edit ${asset.tag}`) : t("Thêm thiết bị", "Add device")} wide onClose={onClose}>
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values, markSaved) => {
          const text = (name: string) => values[name]?.trim() ?? "";
          const digits = priceText.replace(/\D/g, "");
          const body: AssetInput = {
            tag: text("tag"),
            type_id: text("type_id"),
            model: text("model"),
            serial: text("serial"),
            status: (text("status") || asset?.status || "in_stock") as AssetStatus,
            location_id: text("location_id") || null,
            purchased_on: text("purchased_on") || null,
            price: digits ? Number(digits) : null,
            currency,
            supplier: text("supplier"),
            warranty_until: text("warranty_until") || null,
            note: text("note"),
          };
          const saved = asset
            ? await api("PATCH", `/assets/${asset.id}`, { ...body, version: asset.version })
            : await api<SavedAsset>("POST", "/assets", body);
          await refresh();
          toast(t(`Đã lưu ${body.tag}`, `Saved ${body.tag}`));
          markSaved();
          onClose();
          if (!asset) onSaved?.((saved as SavedAsset).id);
        }}
      >
        <div className="form-grid">
          <Field label={t("Mã tài sản", "Asset tag")} name="tag" className="mono" defaultValue={asset?.tag} placeholder="PC-0001" required autoFocus />
          <SelectField label={t("Loại", "Type")} name="type_id" defaultValue={asset?.type_id} required>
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
            <SelectField
              label={t("Trạng thái", "Status")}
              name="status"
              defaultValue={asset?.status}
              hint={t('Dùng nút "Bàn giao" để chuyển sang đang dùng.', 'Use "Hand over" to mark as in use.')}
            >
              {(["in_stock", "repair", "lost", "retired"] as const).map((key) => (
                <option key={key} value={key}>
                  {statuses[key][0]}
                </option>
              ))}
            </SelectField>
          )}
          <SelectField label={t("Vị trí", "Location")} name="location_id" defaultValue={asset?.location_id ?? ""}>
            <option value="">{t("Chưa rõ", "Unknown")}</option>
            {locations.data
              ?.filter((item) => item.active || item.id === asset?.location_id)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </SelectField>
          <Field label={t("Ngày mua", "Purchase date")} name="purchased_on" type="date" defaultValue={asset?.purchased_on ?? ""} />
          <Field label={t("Hết bảo hành", "Warranty until")} name="warranty_until" type="date" defaultValue={asset?.warranty_until ?? ""} />
          <div className="form-field">
            <label htmlFor="asset-price">{t("Đơn giá", "Unit price")}</label>
            <div className="flex items-center gap-2">
              <input
                id="asset-price"
                type="text"
                inputMode="numeric"
                className="input mono flex-1"
                placeholder="18.000.000"
                value={priceText}
                onChange={(event) => setPriceText(formatDigits(event.target.value))}
              />
              <Dropdown
                aria-label={t("Đơn vị tiền tệ", "Currency")}
                className="!w-[92px] flex-none"
                value={currency}
                options={CURRENCIES}
                onChange={setCurrency}
              />
            </div>
          </div>
          <Field label={t("Nhà cung cấp", "Supplier")} name="supplier" defaultValue={asset?.supplier} />
        </div>
        <TextField label={t("Ghi chú", "Note")} name="note" rows={3} defaultValue={asset?.note} />
      </Form>
    </Dialog>
  );
}

function Inventories({ editable }: { editable: boolean }) {
  const t = useT();
  const navigate = useNavigate();
  const refresh = useRefresh();
  const locations = useCatalog("location");
  const inventories = useQuery({ queryKey: ["inventories"], queryFn: () => api<InventorySummary[]>("GET", "/inventories") });
  const [adding, setAdding] = useState(false);
  return (
    <div className="swap flex flex-col gap-3.5">
      <div className="cluster">
        <p className="flex-1 text-muted">
          {t(
            "Mỗi đợt chụp lại danh sách thiết bị, rồi đánh dấu từng máy: có, thiếu hoặc sai thông tin.",
            "Each session takes a snapshot of devices so you can mark each one as found, missing, or mismatched.",
          )}
        </p>
        {editable && (
          <Button variant="primary" onClick={() => setAdding(true)}>
            {t("Bắt đầu kiểm kê", "Start inventory")}
          </Button>
        )}
      </div>
      <Loaded query={inventories} skeleton="table">
        {(data) =>
          data.length ? (
            <table className="table">
              <thead>
                <tr>
                  <th>{t("Đợt kiểm kê", "Inventory")}</th>
                  <th className="w-[15%]">{t("Bắt đầu", "Started")}</th>
                  <th className="w-[26%]">{t("Đã kiểm", "Checked")}</th>
                  <th className="w-[12%]">{t("Có vấn đề", "Issues")}</th>
                  <th className="w-[14%]">{t("Trạng thái", "Status")}</th>
                </tr>
              </thead>
              <tbody>
                {data.map((item) => (
                  <tr key={item.id} data-href="" onClick={() => navigate(`/assets/inventories/${item.id}`)}>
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
                      <Status tone={item.closed_at ? "off" : "ok"}>{item.closed_at ? t("Đã chốt", "Closed") : t("Đang kiểm", "In progress")}</Status>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty title={t("Chưa có đợt kiểm kê nào", "No inventories yet")} />
          )
        }
      </Loaded>
      {adding && (
        <Dialog title={t("Bắt đầu kiểm kê", "Start inventory")} onClose={() => setAdding(false)}>
          <Form
            submit={t("Bắt đầu", "Start")}
            actions={<Button dialogCancel>{t("Hủy", "Cancel")}</Button>}
            onSubmit={async ({ name = "", location_id }, markSaved) => {
              const body: NewInventory = { name, location_id: location_id || null };
              const { id } = await api<SavedAsset>("POST", "/inventories", body);
              await refresh();
              markSaved();
              await navigate(`/assets/inventories/${id}`);
            }}
          >
            <Field label={t("Tên đợt", "Name")} name="name" defaultValue={t(`Kiểm kê ${date(today())}`, `Inventory ${date(today())}`)} required autoFocus />
            <SelectField label={t("Phạm vi", "Scope")} name="location_id">
              <option value="">{t("Tất cả thiết bị", "All devices")}</option>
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
