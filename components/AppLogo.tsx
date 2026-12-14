type AppLogoProps = {
  size?: 'sm' | 'md'
  showText?: boolean
}

export default function AppLogo({ size = 'sm', showText = true }: AppLogoProps) {
  const width = size === 'md' ? 40 : 32
  return (
    <div className="app-logo" data-size={size}>
      <img src="/brand-icon.svg" width={width} height={width} alt={showText ? '' : '跟踪甘特图'} />
      {showText && <span>跟踪甘特图</span>}
    </div>
  )
}
