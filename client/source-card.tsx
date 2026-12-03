import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { StyleSheet, Text, View } from "react-native";
import type { Snapshot } from "../shared/contracts";

type Colors = PluginScreenProps["theme"]["colors"];
type Table = Snapshot["tables"][number];
type Cell = Snapshot["metrics"][number]["value"];

function CellValue({ value, colors }: { value?: Cell; colors: Colors }) {
  if (value == null) return <Text style={{ color: colors.foregroundMuted }}>—</Text>;
  if (typeof value !== "object") {
    return (
      <Text selectable style={[styles.value, { color: colors.foreground }]}>
        {typeof value === "boolean" ? (value ? "Yes" : "No") : String(value)}
      </Text>
    );
  }
  if (value.kind === "status") {
    const statusColors = {
      neutral: colors.foregroundMuted,
      good: colors.statusSuccess,
      warning: colors.statusWarning,
      error: colors.statusDanger,
    };
    return (
      <Text selectable style={[styles.value, { color: statusColors[value.tone] }]}>
        {value.label}
      </Text>
    );
  }
  const total = value.total ? ` / ${value.total}` : "";
  const unit = value.unit ? ` ${value.unit}` : "";
  const width = value.total ? Math.min(100, (value.current / value.total) * 100) : null;
  return (
    <View style={styles.progress}>
      <Text selectable style={[styles.value, { color: colors.foreground }]}>
        {value.current}
        {total}
        {unit}
      </Text>
      {width !== null && (
        <View style={[styles.track, { backgroundColor: colors.surface2 }]}>
          <View style={[styles.fill, { backgroundColor: colors.accent, width: `${width}%` }]} />
        </View>
      )}
    </View>
  );
}

function ResourceTable({
  table,
  colors,
  compact,
}: {
  table: Table;
  colors: Colors;
  compact: boolean;
}) {
  const stacked = compact || table.columns.length > 5;
  const rowBorder = { borderBottomColor: colors.border };
  return (
    <View style={styles.table}>
      <Text style={[styles.tableTitle, { color: colors.foreground }]}>{table.title}</Text>
      {table.rows.length === 0 ? (
        <Text style={{ color: colors.foregroundMuted }}>No entries</Text>
      ) : (
        <>
          {!stacked && (
            <View style={[styles.row, styles.tableHeader, rowBorder]}>
              {table.columns.map((column) => (
                <Text
                  key={column.id}
                  style={[styles.column, styles.caption, { color: colors.foregroundMuted }]}
                >
                  {column.label}
                </Text>
              ))}
            </View>
          )}
          {table.rows.map((row) => (
            <View key={row.id} style={[styles.row, rowBorder, stacked && styles.stackedRow]}>
              {table.columns.map((column) => (
                <View key={column.id} style={stacked ? styles.stackedField : styles.column}>
                  {stacked && (
                    <Text
                      style={[styles.fieldLabel, styles.caption, { color: colors.foregroundMuted }]}
                    >
                      {column.label}
                    </Text>
                  )}
                  <View style={styles.cell}>
                    <CellValue value={row.cells[column.id]} colors={colors} />
                  </View>
                </View>
              ))}
            </View>
          ))}
        </>
      )}
    </View>
  );
}

export function SourceCard({
  source,
  now,
  theme,
  layout,
}: Pick<PluginScreenProps, "theme" | "layout"> & {
  source: Snapshot;
  now: number;
}) {
  const colors = theme.colors;
  const observed = new Date(source.observedAt);
  const stale =
    source.staleAfterSeconds !== undefined &&
    now - observed.getTime() >= source.staleAfterSeconds * 1000;
  return (
    <View style={[styles.card, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
      <View style={styles.titleRow}>
        <Text style={[styles.title, { color: colors.foreground }]}>{source.title}</Text>
        <Text
          style={[styles.caption, { color: stale ? colors.statusWarning : colors.foregroundMuted }]}
        >
          {stale ? "Stale · " : ""}
          {observed.toLocaleString()}
        </Text>
      </View>
      {source.summary && (
        <Text selectable style={{ color: colors.foregroundMuted }}>
          {source.summary}
        </Text>
      )}
      {source.metrics.length > 0 && (
        <View style={styles.metrics}>
          {source.metrics.map((metric, index) => (
            <View
              key={`${metric.label}-${index}`}
              style={[styles.metric, { backgroundColor: colors.surface0 }]}
            >
              <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
                {metric.label}
              </Text>
              <CellValue value={metric.value} colors={colors} />
            </View>
          ))}
        </View>
      )}
      {source.tables.map((table) => (
        <ResourceTable key={table.id} table={table} colors={colors} compact={layout.compact} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 10, padding: 14, gap: 12 },
  titleRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: 8,
  },
  title: { fontSize: 16, fontWeight: "600" },
  caption: { fontSize: 12 },
  value: { fontSize: 14 },
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  metric: { flexGrow: 1, maxWidth: "100%", minWidth: 115, padding: 9, borderRadius: 6, gap: 5 },
  table: { gap: 6 },
  tableTitle: { fontSize: 14, fontWeight: "600" },
  tableHeader: { borderBottomWidth: 1 },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  column: { flex: 1, minWidth: 0 },
  stackedRow: { flexDirection: "column", alignItems: "stretch", gap: 6, paddingVertical: 8 },
  stackedField: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  fieldLabel: { width: "34%" },
  cell: { flex: 1, minWidth: 0 },
  progress: { gap: 4 },
  track: { height: 4, borderRadius: 3, overflow: "hidden" },
  fill: { height: 4, borderRadius: 3 },
});
