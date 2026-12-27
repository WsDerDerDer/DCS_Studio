import {
  InsetGroupCard,
  InsetRow,
  SegmentedControl,
  Toggle,
} from "../../design-system/components";
import {
  useTheme,
  type EditorFontFamily,
  type EditorFontSize,
  type EditorMeasure,
  type ThemePreference,
} from "../../design-system/hooks/useTheme";

export function AppearanceTab() {
  const { theme, setTheme, typography, updateTypography } = useTheme();

  return (
    <div>
      <InsetGroupCard title="外观主题">
        <InsetRow
          label="界面主题"
          description="纯粹黑白双色与暖纸护眼模式，无刺眼高亮按钮"
        >
          <SegmentedControl<ThemePreference>
            ariaLabel="界面主题"
            value={theme}
            onChange={setTheme}
            options={[
              { value: "system", label: "跟随系统" },
              { value: "light", label: "浅色纸白" },
              { value: "paper", label: "暖纸护眼" },
              { value: "dark", label: "深色墨黑" },
            ]}
          />
        </InsetRow>
      </InsetGroupCard>

      <InsetGroupCard title="正文排版">
        <InsetRow label="正文字体">
          <SegmentedControl<EditorFontFamily>
            ariaLabel="正文字体"
            value={typography.fontFamily}
            onChange={(fontFamily) => updateTypography({ fontFamily })}
            options={[
              { value: "serif", label: "思源宋体" },
              { value: "sans", label: "苹方黑体" },
            ]}
          />
        </InsetRow>

        <InsetRow label="字号">
          <SegmentedControl
            ariaLabel="字号"
            value={String(typography.fontSize)}
            onChange={(val) =>
              updateTypography({ fontSize: Number(val) as EditorFontSize })
            }
            options={[
              { value: "16", label: "16px" },
              { value: "17", label: "17px" },
              { value: "18", label: "18px" },
              { value: "20", label: "20px" },
            ]}
          />
        </InsetRow>

        <InsetRow label="行高" description={`${typography.lineHeight.toFixed(2)} 倍`}>
          <input
            type="range"
            min={1.8}
            max={1.95}
            step={0.05}
            value={typography.lineHeight}
            onChange={(e) =>
              updateTypography({ lineHeight: Number(e.target.value) })
            }
            style={{ width: 150 }}
          />
        </InsetRow>

        <InsetRow label="正文栏宽">
          <SegmentedControl
            ariaLabel="正文栏宽"
            value={String(typography.measure)}
            onChange={(val) =>
              updateTypography({ measure: Number(val) as EditorMeasure })
            }
            options={[
              { value: "680", label: "680px" },
              { value: "700", label: "700px" },
              { value: "740", label: "740px" },
            ]}
          />
        </InsetRow>

        <InsetRow label="段首缩进两格（2em）">
          <Toggle
            checked={typography.textIndent}
            onChange={(textIndent) => updateTypography({ textIndent })}
            ariaLabel="段首缩进两格"
          />
        </InsetRow>
      </InsetGroupCard>

      <InsetGroupCard title="实时预览">
        <div style={{ padding: 14 }}>
          <div
            className="dcs-typography-preview"
            data-indent={typography.textIndent ? "true" : "false"}
          >
            <p>
              林渊自寒石上睁眼，玄铁剑在侧，指尖仍残留着三日血战的余烬。石壁微潮，苏清浅留下的那枚青色玉简尚有一缕余温。
            </p>
            <p>
              寒渊矿洞深处忽然传来一声极轻的青铜铃响，回声在石缝间荡开，久久不散。
            </p>
          </div>
        </div>
      </InsetGroupCard>
    </div>
  );
}
