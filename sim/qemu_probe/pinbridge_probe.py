import struct, sys
def I(op,rd,f3,rs1,imm): return ((imm&0xfff)<<20)|(rs1<<15)|(f3<<12)|(rd<<7)|op
def csrrw(rd,csr,rs1): return I(0x73,rd,1,rs1,csr)
def csrrs(rd,csr,rs1): return I(0x73,rd,2,rs1,csr)
def csrrc(rd,csr,rs1): return I(0x73,rd,3,rs1,csr)
def addi(rd,rs1,imm): return I(0x13,rd,0,rs1,imm)
def lui(rd,imm20): return (imm20<<12)|(rd<<7)|0x37
def auipc(rd,imm20): return (imm20<<12)|(rd<<7)|0x17
def sw(rs2,rs1,imm): return ((imm>>5&0x7f)<<25)|(rs2<<20)|(rs1<<15)|(2<<12)|((imm&0x1f)<<7)|0x23
def bne(rs1,rs2,off): o=off&0x1fff; return ((o>>12&1)<<31)|((o>>5&0x3f)<<25)|(rs2<<20)|(rs1<<15)|(1<<12)|((o>>1&0xf)<<8)|((o>>11&1)<<7)|0x63
def jal(rd,off): o=off&0x1fffff; return ((o>>20&1)<<31)|((o>>1&0x3ff)<<21)|((o>>11&1)<<20)|((o>>12&0xff)<<12)|(rd<<7)|0x6f
MRET=0x30200073

def andi(rd,rs1,imm): return I(0x13,rd,7,rs1,imm)
def beq(rs1,rs2,off): o=off&0x1fff; return ((o>>12&1)<<31)|((o>>5&0x3f)<<25)|(rs2<<20)|(rs1<<15)|(0<<12)|((o>>1&0xf)<<8)|((o>>11&1)<<7)|0x63
t0,t1,t2,t3,a0,a1,a2=5,6,7,28,10,11,12
def pr(c): return [addi(t2,0,ord(c)), sw(t2,t1,0)]
code=[]
code+= [auipc(t0,0), addi(t0,t0,0)]
code+= [csrrw(0,0x305,t0)]
code+= [lui(t1,0x60000)]
code+= pr('A')
code+= [lui(t3,0x60004)]
# dedicated: pin4 <- CPU_GPIO_OUT0 (signal 28); signal 29 (IN1) <- pin0
code+= [addi(a0,0,28), sw(a0,t3,0x564)]
code+= [addi(a0,0,0x80), sw(a0,t3,0x1c8)]
code+= [addi(a0,0,1), csrrw(0,0x803,a0)]
for _ in range(4): code+= [addi(a0,0,1), csrrw(0,0x805,a0), csrrw(0,0x805,0)]
code+= pr('D')
# read CSR_GPIO_IN, bit1 = pin0
code+= [csrrs(a1,0x804,0), andi(a2,a1,2)]
i_b=len(code); code+=[0]
code+= pr('H'); i_j=len(code); code+=[0]
lo=len(code); code+= pr('L')
end=len(code)
code[i_b]=beq(a2,0,(lo-i_b)*4); code[i_j]=jal(0,(end-i_j)*4)
# plain GPIO: enable pin7, toggle 3 times (spindle STEP)
code+= [addi(a0,0,0x80), sw(a0,t3,0x24)]
for _ in range(3): code+= [sw(a0,t3,0x08), sw(a0,t3,0x0c)]
code+= pr('P')
# plain GPIO_IN read, pin0 -> bit0
code+= [I(0x03,a1,2,t3,0x3c), andi(a2,a1,1)]
i_b2=len(code); code+=[0]
code+= pr('h'); i_j2=len(code); code+=[0]
lo2=len(code); code+= pr('l')
end2=len(code); code+=[jal(0,0)]
code[i_b2]=beq(a2,0,(lo2-i_b2)*4); code[i_j2]=jal(0,(end2-i_j2)*4)
trap=len(code)
code+= [csrrs(28,0x341,0), addi(28,28,4), csrrw(0,0x341,28)] + pr('T') + [MRET]
code[1]=addi(t0,t0,trap*4)
open(sys.argv[1],'wb').write(b''.join(struct.pack('<I',c) for c in code)); print(len(code),'instrs')
