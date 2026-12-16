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
t0,t1,t2,t3,a0,a1=5,6,7,28,10,11
def pr(c): return [addi(t2,0,ord(c)), sw(t2,t1,0)]
code=[]
code+= [auipc(t0,0), addi(t0,t0,0)]           # [1] patched to trap offset
code+= [csrrw(0,0x305,t0)]                     # mtvec = trap
code+= [lui(t1,0x60000)]                       # UART0
code+= pr('A')
code+= [addi(a0,0,0x3f)]
code+= [csrrw(0,0x803,a0)] + pr('1')           # CSR_GPIO_OEN_USER
code+= [csrrw(0,0x805,a0)] + pr('2')           # CSR_GPIO_OUT_USER write
code+= [csrrs(a1,0x805,0)] + pr('3')           # read back OUT
i_bne=len(code); code+=[0]                     # bne a1,a0,bad
code+= pr('M'); i_j=len(code); code+=[0]       # j end
bad=len(code); code+= pr('N')
end=len(code); code+=[jal(0,0)]
code[i_bne]=bne(a1,a0,(bad-i_bne)*4); code[i_j]=jal(0,(end-i_j)*4)
trap=len(code)
code+= [csrrs(t3,0x341,0), addi(t3,t3,4), csrrw(0,0x341,t3)] + pr('T') + [MRET]
code[1]=addi(t0,t0,trap*4)
open(sys.argv[1],'wb').write(b''.join(struct.pack('<I',c) for c in code)); print(len(code),'instrs, trap at',trap*4)
