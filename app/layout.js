import AuthGate from "../components/AuthGate";

export const metadata = {
  title: "Hệ Thống Quản Lý Dữ Liệu",
};

export default function RootLayout({ children }) {
  return (
    <html lang="vi">
      <body style={{ margin: 0 }}>
        {/* Bọc AuthGate ở layout: page chính giữ nguyên 100%, không cần sửa gì */}
        <AuthGate>{children}</AuthGate>
      </body>
    </html>
  );
}
