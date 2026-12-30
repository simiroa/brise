import { useState } from "react";
import { t } from "../i18n/t";
import { useImportAsk, type ImportTarget } from "../lib/importOptions";
import { ChoiceCards } from "./common/ChoiceCards";
import { ModalShell } from "./ModalShell";

/** 가져오기 대상 모달 — 새 섹션으로 / 첨부로만. 한 배치에 한 번. 호스트는 App 에 한 번 마운트. */
export function ImportOptionsHost() {
  const req = useImportAsk((s) => s.req);
  if (!req) return null;
  return <ImportOptionsModal key={req.files.join("|")} />;
}

function ImportOptionsModal() {
  const req = useImportAsk((s) => s.req)!;
  const [target, setTarget] = useState<ImportTarget>("sections");
  const done = (r: ImportTarget | null) => {
    useImportAsk.setState({ req: null });
    req.resolve(r);
  };
  return (
    <ModalShell
      title={t("export.import_opts_title")}
      onClose={() => done(null)}
      width={460}
      footer={
        <>
          <button type="button" className="btn" onClick={() => done(null)}>
            {t("common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" data-testid="import-opts-go" onClick={() => done(target)}>
            {t("export.import_opts_go")}
          </button>
        </>
      }
    >
      <div className="import-opts">
        <section className="import-opts__group">
          <h3 className="import-opts__title">{t("export.import_opts_target")}</h3>
          <ChoiceCards<ImportTarget>
            ariaLabel={t("export.import_opts_target")}
            testId="import-opts-target"
            value={target}
            onChange={setTarget}
            options={[
              { value: "sections", label: t("export.import_opts_target_sections"), description: t("export.import_opts_target_sections_d") },
              { value: "attach", label: t("export.import_opts_target_attach"), description: t("export.import_opts_target_attach_d") },
            ]}
          />
        </section>
      </div>
    </ModalShell>
  );
}
