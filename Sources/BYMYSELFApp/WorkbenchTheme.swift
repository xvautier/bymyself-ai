import SwiftUI

enum WorkbenchTheme {
    static let paper = color(228, 240, 234)
    static let panel = color(251, 249, 239)
    static let ink = color(19, 43, 62)
    static let muted = color(54, 80, 91)
    static let rule = color(165, 187, 177)
    static let edge = color(88, 114, 134)
    static let blue = color(23, 66, 144)
    static let navy = color(23, 59, 102)
    static let sky = color(230, 238, 248)
    static let shade = color(181, 201, 189)
    static let error = color(131, 39, 35)

    static func mono(_ size: CGFloat, bold: Bool = false) -> Font {
        .custom(bold ? "CourierNewPS-BoldMT" : "CourierNewPSMT", size: size)
    }

    private static func color(_ red: Double, _ green: Double, _ blue: Double) -> Color {
        Color(.sRGB, red: red / 255, green: green / 255, blue: blue / 255)
    }
}

struct WorkbenchButtonStyle: ButtonStyle {
    var prominent = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.isFocused) private var isFocused

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(WorkbenchTheme.mono(12, bold: true))
            .foregroundStyle(prominent ? Color.white : WorkbenchTheme.blue)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(prominent ? WorkbenchTheme.navy : WorkbenchTheme.panel)
            .overlay(Rectangle().strokeBorder(isFocused ? WorkbenchTheme.blue : WorkbenchTheme.edge,
                                              lineWidth: isFocused ? 2 : 1))
            .background(alignment: .topLeading) {
                if isEnabled && !configuration.isPressed {
                    Rectangle().fill(WorkbenchTheme.shade).offset(x: 2, y: 2)
                }
            }
            .offset(x: configuration.isPressed ? 1 : 0, y: configuration.isPressed ? 1 : 0)
            .opacity(isEnabled ? 1 : 0.55)
    }
}

extension View {
    func workbenchPanel(shadow: Bool = true) -> some View {
        background(WorkbenchTheme.panel)
            .overlay { Rectangle().strokeBorder(WorkbenchTheme.edge).allowsHitTesting(false) }
            .background {
                if shadow { Rectangle().fill(WorkbenchTheme.shade).offset(x: 3, y: 3) }
            }
    }

    func workbenchField() -> some View {
        padding(8)
            .background(WorkbenchTheme.panel)
            .overlay { Rectangle().strokeBorder(WorkbenchTheme.edge).allowsHitTesting(false) }
    }
}

struct WorkbenchEmpty: View {
    let title: String
    var message: String? = nil
    var symbol: String

    var body: some View {
        VStack(spacing: 9) {
            Image(systemName: symbol).font(.system(size: 24)).foregroundStyle(WorkbenchTheme.blue)
                .accessibilityHidden(true)
            Text(title).font(WorkbenchTheme.mono(17, bold: true))
            if let message {
                Text(message).font(.callout).foregroundStyle(WorkbenchTheme.muted)
                    .multilineTextAlignment(.center)
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
