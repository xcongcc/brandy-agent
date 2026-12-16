// Violations that `dialog-inputs.test.ts` must report. This file is in the TypeScript program
// but never imported, and `frontendSources` skips `__fixtures__`, so no other guard reads it.
import { Button } from "../button";
import { FormSection } from "../form-section";
import { Tooltip, TooltipTrigger } from "../tooltip";

const tip = { title: "spread" };

export function NativeTitles() {
  return (
    <>
      <span title="span">x</span>
      <Button title="button">x</Button>
      <Tooltip>
        <TooltipTrigger title="trigger">x</TooltipTrigger>
      </Tooltip>
      <span {...{ title: "inline spread" }}>x</span>
      <Button {...tip}>x</Button>
      <FormSection title="a heading prop, allowed">x</FormSection>
    </>
  );
}

export function NativeChoices() {
  return (
    <label>
      x
      <select>
        <option>x</option>
      </select>
      <input type="checkbox" />
    </label>
  );
}

export function nativeDialogs() {
  window.confirm("window");
  alert("bare");
  globalThis.prompt("globalThis");
}

export function ownConfirm() {
  const confirm = () => true;
  return confirm();
}
