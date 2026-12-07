; Fliperama 2600 - controller test cart (original code)
VSYNC = $00
VBLANK = $01
WSYNC = $02
NUSIZ0 = $04
NUSIZ1 = $05
COLUP0 = $06
COLUP1 = $07
COLUPF = $08
COLUBK = $09
CTRLPF = $0A
REFP1 = $0C
PF1 = $0E
PF2 = $0F
RESP0 = $10
AUDC0 = $15
AUDC1 = $16
AUDF0 = $17
AUDF1 = $18
AUDV0 = $19
AUDV1 = $1A
GRP0 = $1B
GRP1 = $1C
HMP0 = $20
HMOVE = $2A
INPT4 = $0C
INPT5 = $0D
SWCHA = $280
SWCHB = $282
INTIM = $284
TIM64T = $296

p0x = $80
p0y = $81
p1x = $82
p1y = $83
g0 = $84
g1 = $85
pfa = $86
pfb = $87
inA = $88
sw = $89
bandA = $90
bandB = $94

.org $F000
Start:
    sei
    cld
    ldx #0
    txa
Clear:
    dex
    txs
    pha
    bne Clear
    lda #40
    sta p0x
    lda #112
    sta p1x
    lda #40
    sta p0y
    sta p1y
    lda #1
    sta CTRLPF

Main:
    lda #2
    sta WSYNC
    sta VBLANK
    sta VSYNC
    sta WSYNC
    sta WSYNC
    lda #0
    sta WSYNC
    sta VSYNC
    lda #43
    sta TIM64T

    lda SWCHA
    eor #$FF
    sta inA
    lda inA
    and #$10
    beq n0u
    lda p0y
    cmp #86
    bcs n0u
    inc p0y
n0u:
    lda inA
    and #$20
    beq n0d
    lda p0y
    beq n0d
    dec p0y
n0d:
    lda inA
    and #$40
    beq n0l
    lda p0x
    beq n0l
    dec p0x
n0l:
    lda inA
    and #$80
    beq n0r
    lda p0x
    cmp #152
    bcs n0r
    inc p0x
n0r:
    lda inA
    and #$01
    beq n1u
    lda p1y
    cmp #86
    bcs n1u
    inc p1y
n1u:
    lda inA
    and #$02
    beq n1d
    lda p1y
    beq n1d
    dec p1y
n1d:
    lda inA
    and #$04
    beq n1l
    lda p1x
    beq n1l
    dec p1x
n1l:
    lda inA
    and #$08
    beq n1r
    lda p1x
    cmp #152
    bcs n1r
    inc p1x
n1r:
    lda inA
    lsr
    lsr
    lsr
    lsr
    tax
    lda DirPF,x
    sta bandA+1
    lda inA
    and #$0F
    tax
    lda DirPF,x
    sta bandA+2
    ldx #0
    lda INPT4
    bmi nf0
    ldx #$0F
nf0:
    stx bandB+1
    ldx #0
    lda INPT5
    bmi nf1
    ldx #$0F
nf1:
    stx bandB+2

    lda #0
    sta bandA
    sta bandB
    sta bandA+3
    sta bandB+3
    lda SWCHB
    sta sw
    and #$01
    bne nrs
    lda #$C0
    ora bandA+3
    sta bandA+3
nrs:
    lda sw
    and #$02
    bne nsl
    lda #$30
    ora bandA+3
    sta bandA+3
nsl:
    lda sw
    and #$08
    beq ncl
    lda #$0C
    ora bandA+3
    sta bandA+3
ncl:
    lda sw
    and #$40
    beq ndl
    lda #$03
    ora bandA+3
    sta bandA+3
ndl:
    lda sw
    and #$80
    beq ndr
    lda #$03
    sta bandB+3
ndr:
    lda sw
    and #$08
    beq bw
    lda #$82
    sta COLUBK
    lda #$1C
    sta COLUPF
    jmp coldone
bw:
    lda #$04
    sta COLUBK
    lda #$0C
    sta COLUPF
coldone:
    lda #$C8
    ldx bandB+1
    beq c0
    lda #$46
c0:
    sta COLUP0
    lda #$2C
    ldx bandB+2
    beq c1
    lda #$46
c1:
    sta COLUP1

    lda bandB+1
    beq s0off
    lda #4
    sta AUDC0
    lda p0y
    lsr
    lsr
    eor #$1F
    sta AUDF0
    lda #6
    sta AUDV0
    jmp s0done
s0off:
    lda #0
    sta AUDV0
s0done:
    lda bandB+2
    beq s1off
    lda #12
    sta AUDC1
    lda p1y
    lsr
    lsr
    eor #$1F
    sta AUDF1
    lda #6
    sta AUDV1
    jmp s1done
s1off:
    lda #0
    sta AUDV1
s1done:
    ldx #0
    lda sw
    and #$40
    beq nz0
    ldx #5
nz0:
    stx NUSIZ0
    ldx #0
    lda sw
    and #$80
    beq nz1
    ldx #5
nz1:
    stx NUSIZ1
    lda #8
    sta REFP1

    lda p0x
    ldx #0
    jsr SetHorizPos
    lda p1x
    ldx #1
    jsr SetHorizPos
    sta WSYNC
    sta HMOVE

vbwait:
    lda INTIM
    bne vbwait
    sta WSYNC
    sta VBLANK
    lda #0
    sta g0
    sta g1
    sta pfa
    sta pfb
    ldy #96
Row:
    sta WSYNC
    lda g0
    sta GRP0
    lda g1
    sta GRP1
    lda pfa
    sta PF1
    lda pfb
    sta PF2
    dey
    tya
    sec
    sbc p0y
    cmp #8
    bcc on0
    lda #0
    beq st0
on0:
    tax
    lda Shape,x
st0:
    sta g0
    tya
    sec
    sbc p1y
    cmp #8
    bcc on1
    lda #0
    beq st1
on1:
    tax
    lda Shape,x
st1:
    sta g1
    ldx BandTab,y
    lda bandA,x
    sta pfa
    lda bandB,x
    sta pfb
    cpy #0
    bne Row

    lda #2
    sta WSYNC
    sta VBLANK
    lda #0
    sta GRP0
    sta GRP1
    sta PF1
    sta PF2
    lda #35
    sta TIM64T
oswait:
    lda INTIM
    bne oswait
    jmp Main

SetHorizPos:
    sta WSYNC
    bit 0
    sec
divloop:
    sbc #15
    bcs divloop
    eor #7
    asl
    asl
    asl
    asl
    sta RESP0,x
    sta HMP0,x
    rts

Shape:
    .byte %01111110
    .byte %11000011
    .byte %10111101
    .byte %11111111
    .byte %11111111
    .byte %11011011
    .byte %01111110
    .byte %00111100
