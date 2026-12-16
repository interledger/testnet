import { PayWithInterledgerMark } from '@/components/icons.tsx'
import { Button, ButtonProps } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'

export type PayButtonProps = Omit<
  ButtonProps,
  'variant' | 'size' | 'aria-label'
>

export const PayButton = ({ className, ...props }: PayButtonProps) => {
  return (
    <Button
      type="submit"
      className={cn('gap-2', className)}
      aria-label="pay"
      {...props}
    >
      <span>Pay with</span>
      <PayWithInterledgerMark className="h-8 w-auto shrink-0" />
    </Button>
  )
}

export const PasskeyPayButton = ({ className, ...props }: PayButtonProps) => {
  return (
    <Button
      type="button"
      className={cn('gap-2', className)}
      aria-label="pay using a passkey"
      {...props}
    >
      <span>Pay with</span>
      <PayWithInterledgerMark className="h-8 w-auto shrink-0" />
      <span>using a passkey</span>
    </Button>
  )
}
