import { useSearchParams } from "react-router";
import { DEFAULT_PAGE_SIZES, type SortState } from "../components/ui";

type Fields = Record<string, readonly string[] | null>;
export type Snapshot = Record<string, string>;

/** Search, filters, sort and page of one table, kept in the URL:
 *
 *   const state = useTableQuery("domains.", { q: null, status: ["active", "expired"] }, ["name", "expires"]);
 *   <SearchInput value={state.values.q} onSearch={(q) => state.update({ q })} />
 *   useSort(found, accessor, null, state.control);
 *   usePagination(sorted, 25, state.pagination);
 *   const options = useTableOptions("domains", { status: "Status" }, state);
 *
 * The prefix keeps tables and the surrounding page from sharing parameters. null accepts any text; a list
 * rejects other values (pass null until the list has loaded). Defaults are left out of the URL. update()
 * returns to page 1 and replaces the history entry; useTableTab adds an entry so Back returns to the last tab. */
export function useTableQuery<const K extends string, F extends Fields>(
  prefix: string, fields: F, keys: readonly K[], initial: SortState<K> = null,
) {
  const [params, navigate] = useSearchParams();
  const get = (key: string) => params.get(prefix + key) ?? "";
  const clean = (key: string, value: string) => {
    const allowed = fields[key];
    return !allowed || allowed.includes(value) ? value : "";
  };
  const values = Object.fromEntries(Object.keys(fields).map(key => [key, clean(key, get(key))])) as Record<keyof F, string>;
  const encode = (sort: SortState<K>) => sort ? sort.key + "." + sort.dir : "none";
  const decode = (value: string): SortState<K> => {
    if (value === "none") return null;
    const [name, dir, ...rest] = value.split(".");
    const key = keys.find(k => k === name);
    return key && !rest.length && (dir === "asc" || dir === "desc") ? { key, dir } : initial;
  };
  const sort = decode(get("sort"));
  const snapshot: Snapshot = { ...values, sort: encode(sort) };
  const size = DEFAULT_PAGE_SIZES.find(n => String(n) === get("size")) ?? 25;
  const page = /^[1-9]\d*$/.test(get("page")) && Number.isSafeInteger(Number(get("page"))) ? Number(get("page")) - 1 : 0;
  function update(changes: Snapshot, index = 0, pageSize: number = size) {
    const next = new URLSearchParams(params);
    const put = (key: string, value: string) => value ? next.set(prefix + key, value) : next.delete(prefix + key);
    for (const key of Object.keys(fields)) put(key, clean(key, changes[key] ?? values[key] ?? ""));
    const order = encode(decode(changes.sort ?? encode(sort)));
    put("sort", order === encode(initial) ? "" : order);
    put("page", index ? String(index + 1) : "");
    put("size", pageSize === 25 ? "" : String(pageSize));
    navigate(next, { replace: true });
  }
  return {
    values, update, snapshot, search: params.toString(),
    control: { sort, onSort: (next: SortState<K>) => update({ sort: encode(next) }) },
    pagination: { page, pageSize: size, setPage: (index: number) => update({}, index), setPageSize: (n: number) => update({}, 0, n) },
  };
}

export function useTableTab<const T extends string>(key: string, tabs: readonly [T, ...T[]]) {
  const [params, navigate] = useSearchParams();
  const tab = tabs.find(value => value === params.get(key)) ?? tabs[0];
  return [tab, (value: T) => {
    if (value === tab) return;
    const next = new URLSearchParams(params);
    if (value === tabs[0]) next.delete(key);
    else next.set(key, value);
    navigate(next);
  }] as const;
}
