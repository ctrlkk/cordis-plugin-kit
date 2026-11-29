import { Tabs as TabsPrimitive } from "radix-ui";
import type { ReactNode } from "react";

interface TabItem {
  value: string;
  label: ReactNode;
  content: ReactNode;
}

interface TabsProps {
  tabs: readonly TabItem[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
}

/** 页签切换：Radix Tabs 二次封装，方向键切换与 roving tabindex 由 Radix 提供。 */
export function Tabs({ tabs, value, defaultValue, onValueChange }: TabsProps) {
  const first = tabs[0]?.value ?? "";
  return (
    <TabsPrimitive.Root
      value={value}
      defaultValue={defaultValue ?? first}
      onValueChange={onValueChange}
      className="tabs"
    >
      <TabsPrimitive.List className="tabs-list">
        {tabs.map((tab) => (
          <TabsPrimitive.Trigger key={tab.value} value={tab.value} className="tabs-trigger">
            {tab.label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {tabs.map((tab) => (
        <TabsPrimitive.Content key={tab.value} value={tab.value} className="tabs-content">
          {tab.content}
        </TabsPrimitive.Content>
      ))}
    </TabsPrimitive.Root>
  );
}
