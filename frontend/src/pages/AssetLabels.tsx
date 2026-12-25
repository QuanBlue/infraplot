import { Link, useLocation } from "react-router";
import { useAssets } from "../api/queries";
import { Button, Empty, Loaded, Panel } from "../components/ui";
import { deviceName, number } from "../lib/format";

/** Sticker sheet: 24 labels on an A4 page, three across. */
export function AssetLabels() {
  const assets = useAssets();
  const state = useLocation().state as { ids?: string[] } | null;
  const chosen = new Set(state?.ids);
  return (
    <Panel>
      <div className="cluster no-print">
        <div className="flex-1">
          <h1>In nhãn QR</h1>
          <p className="text-muted">Dán lên máy. Quét bằng điện thoại để mở hồ sơ thiết bị, cần đăng nhập mới xem được.</p>
        </div>
        <Link className="btn" to="/assets">
          Về danh sách
        </Link>
        <Button variant="primary" onClick={() => window.print()}>
          In
        </Button>
      </div>
      <Loaded query={assets}>
        {(data) => {
          const shown = data.filter((asset) => (chosen.size ? chosen.has(asset.id) : asset.status !== "retired"));
          if (!shown.length) return <Empty title="Không có thiết bị nào để in" />;
          return (
            <>
              <p className="no-print text-muted">{number(shown.length)} nhãn, 24 nhãn mỗi trang A4.</p>
              <div className="labels">
                {shown.map((asset) => (
                  <div key={asset.id} className="label">
                    <img src={`/api/v1/assets/${asset.id}/qr`} alt="" width={76} height={76} />
                    <div className="min-w-0">
                      <b className="mono !text-[15px]">{asset.tag}</b>
                      <span className="line-clamp-2">{deviceName(asset.type, asset.model)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          );
        }}
      </Loaded>
    </Panel>
  );
}
