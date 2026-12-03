import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";

/**
 * Base UI Tabs: a tablist with arrow keys (looping), Home/End, and one tab
 * stop; Enter or Space selects the focused tab. Unstyled here; callers style
 * the parts with `data-active` and tokens.
 */
function Tabs(props: TabsPrimitive.Root.Props) {
  return <TabsPrimitive.Root data-slot="tabs" {...props} />;
}

function TabsList({
  activateOnFocus = false,
  loopFocus = true,
  ...props
}: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      activateOnFocus={activateOnFocus}
      loopFocus={loopFocus}
      {...props}
    />
  );
}

function TabsTab(props: TabsPrimitive.Tab.Props) {
  return <TabsPrimitive.Tab data-slot="tabs-tab" {...props} />;
}

function TabsPanel(props: TabsPrimitive.Panel.Props) {
  return <TabsPrimitive.Panel data-slot="tabs-panel" {...props} />;
}

export { Tabs, TabsList, TabsPanel, TabsTab };
