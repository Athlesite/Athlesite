/** The Studio has its own bar and none of the site's header or footer. This is what "Skip to content" goes to. */
export default function StudioLayout({ children }: { children: React.ReactNode }) {
  return (
    <div id="main-content" className="flex-1">
      {children}
    </div>
  );
}
