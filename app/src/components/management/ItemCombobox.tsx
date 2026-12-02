import { useCallback } from "react";
import { Badge, Flex, Text } from "@radix-ui/themes";

import { managementApi } from "../../services/management";
import { findExactItem, isReferenceOnly, itemPickerLabel, itemSuggestions } from "../../utils/item-picker";
import Combobox from "./Combobox";

export type ItemComboboxProps = {
  tunnelId: string;
  value: string;
  onChange: (value: string) => void;
};

export default function ItemCombobox({ tunnelId, value, onChange }: ItemComboboxProps) {
  const loadOptions = useCallback(
    async (query: string) => {
      try {
        const rows = await managementApi.searchItems(tunnelId, query, 30);
        return itemSuggestions(rows, query);
      } catch {
        return [];
      }
    },
    [tunnelId],
  );

  const resolveLabel = useCallback(
    async (id: string): Promise<string | null> => {
      if (!id) return null;
      try {
        const rows = await managementApi.searchItems(tunnelId, id, 5);
        const hit = findExactItem(rows, id);
        return hit ? itemPickerLabel(hit) : id;
      } catch {
        return id;
      }
    },
    [tunnelId],
  );

  return (
    <Combobox
      value={value}
      onChange={onChange}
      loadOptions={loadOptions}
      getOptionValue={(it) => it.id}
      isOptionDisabled={isReferenceOnly}
      resolveLabel={resolveLabel}
      renderOption={(it) => (
        <Flex direction="column" align="start" gap="1">
          <Text size="2">{it.name || it.id}</Text>
          {it.name && it.name !== it.id ? <Text size="1" color="gray" className="mono">{it.id}</Text> : null}
          {isReferenceOnly(it) ? (
            <Flex gap="1" align="center" wrap="wrap">
              <Badge color="amber">Reference only</Badge>
              <Text size="1">Internal or deprecated; not offered for grants.</Text>
            </Flex>
          ) : null}
        </Flex>
      )}
      placeholder="Pick an item..."
      searchPlaceholder="Search by name or internal ID…"
    />
  );
}
