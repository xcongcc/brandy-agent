import { FormSection } from "@/components/ui/form-section";
import { useRef } from "react";

import { t } from "../../lib/i18n";
import type { Package, Resource } from "../../mygo";
import { ConfiguredPaths } from "./ConfiguredPaths";
import { PiPackages } from "./PiPackages";
import type { PiConfigActions } from "./use-pi-config";

export function ExtensionsSection({
  extensions,
  packages,
  path,
  onPath,
  packageSource,
  onPackageSource,
  divided,
  actions,
}: {
  extensions: Resource[];
  packages: Package[];
  path: string;
  onPath: (path: string) => void;
  packageSource: string;
  onPackageSource: (source: string) => void;
  divided: boolean;
  actions: PiConfigActions;
}) {
  const section = useRef<HTMLDivElement>(null);
  return (
    <FormSection
      divided={divided}
      title={t("Extensions")}
      focusRef={section}
      description={t("Extension files and folders. Packages are installed by pi at session start.")}
    >
      <ConfiguredPaths
        kind="extensions"
        items={extensions}
        value={path}
        onChange={onPath}
        label={t("Extension path")}
        placeholder={t("Path to an extension file or folder")}
        button={t("Add extension path")}
        empty={t("No extensions found.")}
        section={section}
        actions={actions}
      />
      <PiPackages
        packages={packages}
        source={packageSource}
        onSource={onPackageSource}
        actions={actions}
      />
    </FormSection>
  );
}
